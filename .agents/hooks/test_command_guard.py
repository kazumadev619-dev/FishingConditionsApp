"""command_guard.py のテスト。

実行: python3 -m unittest discover -s .agents/hooks
"""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import command_guard  # noqa: E402

SCRIPT = HERE / "command_guard.py"


def git(cwd, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args], cwd=cwd, check=True, capture_output=True)


class OcrReviewTest(unittest.TestCase):
    def test_block(self):
        for command in ["ocr review", "ocr review --from develop", "npx ocr review", "cd x && ocr review",
                        "ocr --format json review", "ocr --from develop review", "docker compose exec app ocr review"]:
            with self.subTest(command=command):
                self.assertIsNotNone(command_guard.check(command))

    def test_allow_delegate(self):
        for command in ["ocr delegate preview --format json", "ocr delegate rule --format json a.ts", "grep -rn 'ocr review' docs",
                        "ocr delegate rule review", "echo do not run ocr review", "grep -rn -- ocr review", "echo 'exec ocr review'"]:
            with self.subTest(command=command):
                self.assertIsNone(command_guard.check(command))


class VerifierTest(unittest.TestCase):
    """pr-verifier は読むだけ。コミット・push・GitHub への書き込み・kubectl をしない。"""

    WRITES = [
        "git commit -m x",
        "git -C /tmp/w push origin HEAD",
        "gh pr comment 1 --body x",
        "gh pr review 1 --approve",
        "gh issue create --title x",
        "kubectl get pods",
        "gh pr ready 1",
        "gh --repo o/r pr comment 1 --body x",
        "gh pr -R o/r comment 1 --body x",
        "gh api -X POST repos/o/r/issues/1/comments",
        "gh api -XDELETE repos/o/r/issues/comments/1",
        "gh api --method=PATCH repos/o/r/pulls/1",
        "gh api repos/o/r/issues/1/comments -f body=x",
        "gh api repos/o/r/issues/1/comments -F body=@x.md",
        "gh api repos/o/r/issues --field=title=x",
        "gh api repos/o/r/issues --input body.json",
        'bash -c "git push"',
        'bash -lc "git push"',
        "sh -ec 'git commit -m x'",
        "gh release create v1",
        "gh release delete v1 --yes",
        "gh workflow run deploy.yml",
        "gh run rerun 1",
        "gh api -X GET repos/o/r -X DELETE",
    ]

    def test_test_evaluator_is_read_only_too(self):
        for command in self.WRITES:
            with self.subTest(command=command):
                reason = command_guard.check(command, agent_type="test-evaluator")
                self.assertIsNotNone(reason)
                self.assertNotIn("pr-verifier", reason)

    def test_block_writes_by_verifier(self):
        for command in self.WRITES:
            with self.subTest(command=command):
                self.assertIsNotNone(command_guard.check(command, agent_type="pr-verifier"))

    def test_others_are_not_restricted(self):
        for command in self.WRITES:
            with self.subTest(command=command):
                self.assertIsNone(command_guard.check(command))
                self.assertIsNone(command_guard.check(command, agent_type="general-purpose"))

    def test_verifier_can_read(self):
        for command in ["gh pr view 1 --json files", "gh pr diff 1", "git fetch origin", "git diff --stat", "gh issue view 2",
                        "gh --repo o/r pr view 1", "gh pr -R o/r diff 1",
                        "gh api repos/o/r/pulls/1/comments", "gh api -X GET repos/o/r/pulls --paginate",
                        "gh api --method=get repos/o/r/pulls", 'bash -lc "git log -1"',
                        "gh api -X GET search/issues -f q=repo:o/r", "gh api --method GET repos/o/r/pulls -F per_page=5",
                        "gh release view v1", "gh workflow view ci.yml", "gh run view 1", "gh pr checks 1"]:
            with self.subTest(command=command):
                self.assertIsNone(command_guard.check(command, agent_type="pr-verifier"))

    def test_main_worktree_is_read_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            main = Path(tmp) / "main"
            main.mkdir()
            git(main, "init", "-q")
            git(main, "commit", "-q", "--allow-empty", "-m", "init")
            linked = Path(tmp) / "linked"
            git(main, "worktree", "add", "-q", "--detach", str(linked))
            for command in ["git checkout --detach HEAD", "git switch develop", "npm ci", "python3 .agents/skills/mutation-test/mutate.py run s.json",
                            "git reset --hard HEAD", "git restore a.ts", "git clean -fd", "npm install", "npm i zod", "gh pr checkout 1",
                            "./mutate.py run s.json", "env -u NODE_OPTIONS python3 -I x/mutate.py run s.json"]:
                with self.subTest(command=command):
                    self.assertIsNotNone(command_guard.check(command, agent_type="pr-verifier", cwd=str(main)))
                    self.assertIsNone(command_guard.check(command, agent_type="pr-verifier", cwd=str(linked)))


    def test_mutate_py_as_a_file_to_read_is_allowed(self):
        with tempfile.TemporaryDirectory() as tmp:
            git(tmp, "init", "-q")
            for command in ["cat .agents/skills/mutation-test/mutate.py", "git show HEAD:x/mutate.py", "grep -n run mutate.py",
                            "python3 x/mutate.py --help", "python3 x/mutate.py extract-step ci.yml s", "python3 -m py_compile x/mutate.py"]:
                with self.subTest(command=command):
                    self.assertIsNone(command_guard.check(command, agent_type="pr-verifier", cwd=tmp))


class DepthTest(unittest.TestCase):
    def test_too_deep_nesting_is_blocked(self):
        command = "ocr review"
        for _ in range(8):
            command = f"echo $({command})"
        self.assertIsNotNone(command_guard.check(command))


class ProtocolTest(unittest.TestCase):
    def run_hook(self, payload):
        return subprocess.run([sys.executable, str(SCRIPT)], input=json.dumps(payload), capture_output=True, text=True, timeout=30)

    def test_claude(self):
        result = self.run_hook({"tool_name": "Bash", "tool_input": {"command": "ocr review"}})
        self.assertEqual(result.returncode, 2)
        self.assertIn("delegate", result.stderr)
        result = self.run_hook({"tool_name": "Bash", "agent_type": "pr-verifier", "tool_input": {"command": "git push"}})
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.run_hook({"tool_name": "Bash", "tool_input": {"command": "git push"}}).returncode, 0)

    def test_antigravity(self):
        result = self.run_hook({"hookEventName": "PreToolUse", "toolCall": {"name": "run_command", "args": {"CommandLine": "ocr review"}}})
        self.assertEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stdout)["decision"], "deny")


if __name__ == "__main__":
    unittest.main()
