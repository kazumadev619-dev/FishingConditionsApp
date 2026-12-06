#!/usr/bin/env python3
"""このリポジトリで実行しないと決めたコマンドを止める PreToolUse hook。

- `ocr review`（API キーが要る既定モード。レビューは `ocr delegate`）
- pr-verifier の実行中の、コミット・push・GitHub への書き込み・kubectl
- pr-verifier が本体の作業ツリーにいるときの、checkout・npm ci・変異の注入

secret_guard.py と同じく、うっかりを防ぐ網であって境界ではない。pr-verifier の判定は、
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

GIT_VALUE_FLAGS = {"-C", "-c", "--git-dir", "--work-tree"}
GH_VALUE_FLAGS = {"-R", "--repo"}
GH_API_BODY_LONG = {"--field", "--raw-field", "--input"}
GH_WRITES = {
    "pr": {"comment", "review", "create", "edit", "merge", "close", "reopen", "ready"},
    "issue": {"comment", "create", "edit", "close", "reopen", "delete"},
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
    """GET 以外のメソッドか、本文を送るフラグがあれば書き込みとみなす。"""
    for i, a in enumerate(rest):
        name, _, value = a.partition("=")
        if name in GH_API_BODY_LONG or a.startswith(("-f", "-F")):
            return True
        method = None
        if a in ("-X", "--method"):
            method = rest[i + 1] if i + 1 < len(rest) else ""
        elif name == "--method":
            method = value
        elif a.startswith("-X"):
            method = a[2:].lstrip("=")
        if method is not None and method.upper() != "GET":
            return True
    return False


def verifier_reason(name: str, rest: List[str], cwd: Optional[str]) -> Optional[str]:
    words = secret_guard.non_flag_words(rest, GIT_VALUE_FLAGS)
    if name == "git" and words[:1] in (["commit"], ["push"]):
        return f"pr-verifier はコミットも push もしない（`git {words[0]}`）"
    if name == "gh":
        gh_words = secret_guard.non_flag_words(rest, GH_VALUE_FLAGS)
        if gh_words[1:2] and gh_words[1] in GH_WRITES.get(gh_words[0], set()):
            return f"pr-verifier は GitHub へ書き込まない（`gh {gh_words[0]} {gh_words[1]}`）"
        if gh_words[:1] == ["api"] and gh_api_writes(rest):
            return "pr-verifier は GitHub へ書き込まない（`gh api` の GET 以外・本文つき）"
    if name == "kubectl":
        return "pr-verifier は本番クラスタに kubectl を向けない"
    changes_files = (
        (name == "git" and words[:1] in (["checkout"], ["switch"]))
        or (name == "npm" and words[:1] == ["ci"])
        or any(secret_guard.program(a) == "mutate.py" for a in [name, *rest])
    )
    if changes_files and in_main_worktree(cwd):
        return "本体の作業ツリーでは読むだけのレビューにする（checkout・npm ci・変異の注入をしない）"
    return None


def check(command: str, agent_type: Optional[str] = None, cwd: Optional[str] = None, depth: int = 0) -> Optional[str]:
    """止める理由を返す。止めないなら None。"""
    if depth > secret_guard.MAX_DEPTH:
        return None
    main_part, heredoc_substitutions = secret_guard.strip_heredocs(command)
    outer, substitutions = secret_guard.extract_substitutions(main_part)
    for inner in heredoc_substitutions + substitutions:
        reason = check(inner, agent_type, cwd, depth + 1)
        if reason:
            return reason
    for cmd in secret_guard.split_commands(secret_guard.tokenize(outer)):
        positions, _ = secret_guard.command_positions(cmd.args)
        for k in sorted(positions):
            name = secret_guard.program(cmd.args[k])
            rest = cmd.args[k + 1 :]
            if name == "ocr" and rest[:1] == ["review"]:
                return "`ocr review` は使わない。`ocr delegate preview` / `ocr delegate rule` を使う"
            if name in secret_guard.SHELLS:
                # `-lc` や `-ec` のような結合したフラグも見る（secret_guard の rule_nested_shell と同じ）
                for i, a in enumerate(rest[:-1]):
                    if a.startswith("-") and not a.startswith("--") and "c" in a[1:]:
                        reason = check(rest[i + 1], agent_type, cwd, depth + 1)
                        if reason:
                            return reason
                        break
            if agent_type == "pr-verifier":
                reason = verifier_reason(name, rest, cwd)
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
