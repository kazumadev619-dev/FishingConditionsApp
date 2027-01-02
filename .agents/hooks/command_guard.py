#!/usr/bin/env python3
"""このリポジトリで実行しないと決めたコマンドを止める PreToolUse hook。

- `ocr review`（API キーが要る既定モード。レビューは `ocr delegate`）
- pr-verifier・test-evaluator の実行中の、コミット・push・GitHub への書き込み・kubectl
- pr-verifier・test-evaluator が本体の作業ツリーにいるときの、checkout・npm ci・変異の注入

secret_guard.py と同じく、うっかりを防ぐ網であって境界ではない。この2つの判定は、
Claude Code が hook の入力に載せる agent_type による（汎用エージェントに代役をさせた場合と
Antigravity には効かない）。

テスト: python3 -m unittest discover -s .agents/hooks
"""

import json
import os
import subprocess
import sys
from typing import List, Optional

import secret_guard

# 読むだけの検証役。agent_type がこれらのときに書き込みを止める
VERIFIERS = ("pr-verifier", "test-evaluator")
GIT_VALUE_FLAGS = {"-C", "-c", "--git-dir", "--work-tree"}
GH_VALUE_FLAGS = {"-R", "--repo"}
GH_API_BODY_LONG = {"--field", "--raw-field", "--input"}
# 引数を文字列として扱うだけのコマンド。後ろの `run` や `--` を「別のコマンドの始まり」とみなさない
TEXT_COMMANDS = {"echo", "printf", "grep", "egrep", "fgrep", "rg"}
GH_WRITES = {
    "pr": {"comment", "review", "create", "edit", "merge", "close", "reopen", "ready"},
    "issue": {"comment", "create", "edit", "close", "reopen", "delete"},
    "release": {"create", "delete", "delete-asset", "edit", "upload"},
    "workflow": {"run", "enable", "disable"},
    "run": {"rerun", "cancel", "delete"},
}


def in_main_worktree(cwd: Optional[str]) -> bool:
    result = subprocess.run(
        ["git", "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
        cwd=cwd,
        capture_output=True,
        text=True,
    )
    lines = result.stdout.split("\n")
    return result.returncode == 0 and lines[0] == lines[1]


def gh_api_writes(rest: List[str]) -> bool:
    """明示したメソッドが GET 以外なら書き込み。指定が無ければ、本文を送るフラグがあると POST になる。"""
    method = None
    sends_body = False
    for i, a in enumerate(rest):
        name, _, value = a.partition("=")
        if name in GH_API_BODY_LONG or a.startswith(("-f", "-F")):
            sends_body = True
        elif a in ("-X", "--method"):
            method = rest[i + 1] if i + 1 < len(rest) else ""
        elif name == "--method":
            method = value
        elif a.startswith("-X"):
            method = a[2:].lstrip("=")
    return sends_body if method is None else method.upper() != "GET"


def runs_mutation(name: str, rest: List[str]) -> bool:
    """mutate.py の run を実行するか。ファイルとして読むだけ・--help・extract-step は含めない。"""
    args = [name, *rest]
    if secret_guard.INTERPRETER.match(name):
        args = args[1:]
        while args and args[0].startswith("-"):
            args = args[1:]
    return bool(args) and secret_guard.program(args[0]) == "mutate.py" and args[1:2] == ["run"]


def verifier_reason(agent: str, name: str, rest: List[str], cwd: Optional[str]) -> Optional[str]:
    words = secret_guard.non_flag_words(rest, GIT_VALUE_FLAGS)
    if name == "git" and words[:1] in (["commit"], ["push"]):
        return f"{agent} はコミットも push もしない（`git {words[0]}`）"
    if name == "gh":
        gh_words = secret_guard.non_flag_words(rest, GH_VALUE_FLAGS)
        if gh_words[1:2] and gh_words[1] in GH_WRITES.get(gh_words[0], set()):
            return f"{agent} は GitHub へ書き込まない（`gh {gh_words[0]} {gh_words[1]}`）"
        if gh_words[:1] == ["api"] and gh_api_writes(rest):
            return f"{agent} は GitHub へ書き込まない（`gh api` の GET 以外・本文つき）"
    if name == "kubectl":
        return f"{agent} は本番クラスタに kubectl を向けない"
    changes_files = (
        (name == "git" and words[:1] in (["checkout"], ["switch"], ["reset"], ["restore"], ["clean"]))
        or (name == "npm" and words[:1] in (["ci"], ["install"], ["i"]))
        or (name == "gh" and secret_guard.non_flag_words(rest, GH_VALUE_FLAGS)[:2] == ["pr", "checkout"])
        or runs_mutation(name, rest)
    )
    if changes_files and in_main_worktree(cwd):
        return "本体の作業ツリーでは読むだけのレビューにする（checkout・reset・npm install・変異の注入をしない）"
    return None


def check(command: str, agent_type: Optional[str] = None, cwd: Optional[str] = None, depth: int = 0) -> Optional[str]:
    """止める理由を返す。止めないなら None。"""
    if depth > secret_guard.MAX_DEPTH:
        return "コマンド置換やシェルの入れ子が深すぎて判定しきれない"
    main_part, heredoc_substitutions = secret_guard.strip_heredocs(command)
    outer, substitutions = secret_guard.extract_substitutions(main_part)
    for inner in heredoc_substitutions + substitutions:
        reason = check(inner, agent_type, cwd, depth + 1)
        if reason:
            return reason
    for cmd in secret_guard.split_commands(secret_guard.tokenize(outer)):
        positions, program_at = secret_guard.command_positions(cmd.args)
        if program_at is not None and secret_guard.program(cmd.args[program_at]) in TEXT_COMMANDS:
            positions = {program_at}
        for k in sorted(positions):
            name = secret_guard.program(cmd.args[k])
            rest = cmd.args[k + 1 :]
            # フラグやその値が先に来ても、サブコマンドは review か delegate のうち先に現れた方
            if name == "ocr" and next((a for a in rest if a in ("review", "delegate")), None) == "review":
                return "`ocr review` は使わない。`ocr delegate preview` / `ocr delegate rule` を使う"
            if name in secret_guard.SHELLS:
                # `-lc` や `-ec` のような結合したフラグも見る（secret_guard の rule_nested_shell と同じ）
                for i, a in enumerate(rest[:-1]):
                    if a.startswith("-") and not a.startswith("--") and "c" in a[1:]:
                        reason = check(rest[i + 1], agent_type, cwd, depth + 1)
                        if reason:
                            return reason
                        break
            if agent_type in VERIFIERS:
                reason = verifier_reason(agent_type, name, rest, cwd)
                if reason:
                    return reason
    return None


def main() -> int:
    try:
        payload = json.loads(sys.stdin.read())
    except json.JSONDecodeError:
        payload = None
    if not isinstance(payload, dict):
        # 終了コード 2 は「止める」の意味になるので 1 にする（secret_guard と同じ）
        print("command_guard: hook の入力を読めなかった。判定せずに通す", file=sys.stderr)
        return 1
    antigravity = "toolCall" in payload or "hookEventName" in payload
    if antigravity:
        args = (payload.get("toolCall") or {}).get("args") or {}
        command = args.get("CommandLine") or ""
        cwd = args.get("Cwd") or payload.get("cwd")
    else:
        command = (payload.get("tool_input") or {}).get("command") or ""
        cwd = payload.get("cwd")
    reason = check(command, payload.get("agent_type"), cwd or os.getcwd())
    if reason is None:
        return 0
    message = f"command_guard: {reason}（.agents/hooks/command_guard.py）"
    if antigravity:
        print(json.dumps({"decision": "deny", "reason": message}, ensure_ascii=False))
        return 0
    print(message, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
