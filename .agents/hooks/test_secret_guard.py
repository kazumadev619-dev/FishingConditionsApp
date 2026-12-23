"""secret_guard.py のテスト。

実行: python3 .agents/hooks/test_secret_guard.py

BLOCK は止めるべきコマンド、ALLOW はこのリポジトリのスキルやエージェントが実際に使っているコマンド。
ALLOW の多くは .agents/skills/ と .agents/agents/ に書かれている形そのままで、
止めてしまうと手順が回らなくなる。
"""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import secret_guard  # noqa: E402

SCRIPT = HERE / "secret_guard.py"

BLOCK = [
    # sops はどの形でも Claude から実行しない
    "sops -d k8s/secret.enc.yaml",
    "sops --version",
    "cd k8s && sops secret.enc.yaml",
    "/usr/local/bin/sops -d k8s/secret.enc.yaml",
    "sudo sops -d k8s/secret.enc.yaml",
    "bash -c 'sops -d k8s/secret.enc.yaml'",
    'echo "$(sops -d k8s/secret.enc.yaml)"',
    "x=`sops -d k8s/secret.enc.yaml`",
    "sops -d k8s/secret.enc.yaml | kubectl apply -f -",
    # 秘密ファイルの中身を出す
    "cat .env.local",
    "cat ../.env.local",
    "cat .env",
    "head -n 3 .env",
    "tail .env.production.local",
    "less /Users/someone/proj/.env.local",
    "grep AUTH_SECRET .env.local",
    "grep -E '^DATABASE_URL=' .env.local",
    "grep -A2 DATABASE .env.local",
    "rg DATABASE .env.local",
    "sed -n 1,5p .env.local",
    "awk -F= '{print $2}' .env.local",
    "sort < .env.local",
    "tr -d x < .env.local",
    "while read -r l; do echo \"$l\"; done < .env.local",
    "cat .env.local | head",
    'echo "$(cat .env.local)"',
    "cat <(cat .env.local)",
    "sudo cat .env.local",
    "npx dotenv -e .env.local -- cat .env.local",
    "cat .env.local 2>&1",
    "cat 2>/dev/null .env.local",
    "printenv AUTH_SECRET 2> /dev/null",
    "head -n 2 >/dev/null .env.local | cat",
    "sops -d k8s/secret.enc.yaml > /dev/null",
    "bash -c 'sops -d k8s/secret.enc.yaml' > /dev/null",
    "cat ~/.kube/config",
    "cat ~/.kube/fishing-ci.yaml",
    "grep -e AUTH .env.local",
    "grep -iE AUTH -- .env.local",
    "grep -- -v .env.local",
    "grep --regexp=AUTH .env.local",
    "awk -f prog.awk .env.local",
    "jq . ~/.config/gh/hosts.yml",
    "cat kubeconfig",
    "cat ~/.ssh/id_ed25519",
    "cat deploy_rsa",
    "cat server.key",
    "openssl rsa -in tls.pem -text",
    "cat ~/.config/sops/age/keys.txt",
    "cat k8s/secret.yaml",
    "cat k8s/db-secret.yaml",
    "cat ~/.config/gh/hosts.yml",
    "cat ~/.docker/config.json",
    "cat ~/.npmrc",
    "cat ~/.netrc",
    "cat ~/.aws/credentials",
    "cat ~/.pgpass",
    # 別のホストで出しても会話ログに出るのは同じ
    "ssh pi@raspberrypi.local cat /home/pi/.kube/config",
    "ssh -p 2222 pi 'cat /etc/rancher/k3s/k3s.yaml'",
    "env -u NODE_OPTIONS cat .env.local",
    "perl -ne 'print' .env.local",
    "find . -name '.env*' -exec head -5 {} +",
    'cat <<< "$AUTH_SECRET"',
    "k get secret x -o yaml",
    "kubectl apply -f k8s/secret.yaml --dry-run=client -o yaml",
    "base64 .env.local",
    "xxd .env.local",
    "diff .env.example .env.local",
    "docker compose exec app cat /app/.env.local",
    "python3 -c \"print(open('.env.local').read())\"",
    "node -p \"require('fs').readFileSync('.env.local', 'utf8')\"",
    "cat <<EOF\n$(cat .env.local)\nEOF",
    "if true; then cat .env.local; fi",
    "timeout 5 cat .env.local",
    'eval "cat .env.local"',
    "grep -eclass .env.local",
    "curl -s http://localhost:3000/#top; cat .env.local",
    # 入れ子が深すぎるものは判定しきれないので止める
    'echo "$(echo "$(echo "$(echo "$(echo "$(echo "$(echo ok)")")")")")"',
    # 環境変数として持っている秘密を出す
    "env",
    "printenv",
    "env | sort",
    "env -u NODE_OPTIONS",
    "printenv AUTH_SECRET",
    "echo $DATABASE_URL",
    'echo "${AUTH_GOOGLE_SECRET}"',
    "printf '%s\\n' \"$RESEND_API_KEY\"",
    "export -p",
    "export",
    "set",
    "declare -p",
    "npx dotenv -e .env.local -- node -e 'console.log(process.env.DATABASE_URL)'",
    "npx dotenv -e .env.local -- node -e 'console.log(process.env)'",
    "node -e 'console.log(JSON.stringify(process.env))'",
    "python3 -c 'import os; print(os.environ)'",
    "python3 -c 'import os; print(os.environ[\"AUTH_SECRET\"])'",
    "python3 -c 'import os; print(os.getenv(\"POSTGRES_PASSWORD\"))'",
    "docker compose exec app env",
    "docker compose exec app printenv AUTH_SECRET",
    "kubectl exec deploy/fishing-app -- env",
    "npx dotenv -e .env.local -p AUTH_SECRET",
    # Kubernetes の Secret の値や接続情報を出す
    "kubectl get secret fishing-app-secret -o yaml",
    "kubectl -n fishing get secrets -ojson",
    "kubectl get secret x --output=jsonpath='{.data}'",
    "kubectl get secret x -o=json",
    "kubectl get secrets,configmaps -o yaml",
    "kubectl get secret/fishing-app-secret -o go-template='{{.data}}'",
    "kubectl get secret x --template='{{.data}}'",
    "k3s kubectl get secret x -o yaml",
    "sudo k3s kubectl get secret x -o yaml",
    "kubectl config view --raw",
    "kubectl config view --flatten",
    "kubectl create secret generic x --from-literal=AUTH_SECRET=abc",
    "kubectl create secret generic x --from-env-file=.env.local --dry-run=client -o yaml",
    # Docker が .env.local の値を展開して出す
    "docker compose config",
    "cd docker && docker compose --env-file ../.env.local config",
    "docker-compose config",
    "docker compose config --services --environment",
    "docker inspect fishing-app",
    "docker container inspect fishing-app",
    "docker inspect -f '{{.Config.Env}}' fishing-app",
    "docker inspect --format '{{json .Config}}' fishing-app",
    # GitHub のトークン
    "gh auth token",
    "gh auth status --show-token",
    "gh auth status -t",
    "gh auth status --show-token=true",
    # 閉じていないクォートでも素通りさせない
    'cat .env.local "oops',
]

ALLOW = [
    # 値を出さずに存在だけ確かめる
    "grep -c '^AUTH_SECRET=' .env.local",
    "grep -qE '^AUTH_SECRET=.+' .env.local && echo set",
    "grep -l AUTH .env.local",
    "grep --count AUTH .env.local",
    "grep -c AUTH < .env.local",
    "for v in DATABASE_URL REDIS_URL AUTH_SECRET AUTH_URL; do printf '%s %s\\n' \"$v\" \"$(grep -c \"^$v=\" .env.local)\"; done",
    'echo "$(grep -c AUTH .env.local)"',
    "wc -l .env.local",
    "wc -l < .env.local",
    # 標準出力を捨てていれば値は出ない
    "printenv GITHUB_PERSONAL_ACCESS_TOKEN >/dev/null && echo set",
    "grep AUTH_SECRET .env.local > /dev/null && echo found",
    "cat .env.local &>/dev/null",
    "ls -la .env.local",
    "test -f .env.local && echo ok",
    "git check-ignore -v .env.local",
    "echo ${AUTH_SECRET:+set}",
    "echo ${#AUTH_SECRET}",
    "node -e 'process.exit(process.env.AUTH_SECRET ? 0 : 1)'",
    "node -e 'console.log(Object.keys(process.env).length)'",
    # .env.local を読み込んで使うだけ（中身は出さない）
    "cd docker && docker compose --env-file ../.env.local up -d postgres redis && cd ..",
    "npx dotenv -e .env.local -- prisma migrate status",
    "npx dotenv -e .env.local -- node .agents/skills/run-app-locally/session-cookie.mjs \"$J\" a@example.invalid",
    "npx dotenv -e .env.local -- node --import tsx/esm check.ts",
    "APP_PORT=3100 docker compose --env-file ../.env.local up -d --build app",
    "docker compose --env-file ../.env.local --profile tools run --rm migrator",
    "node --env-file=.env.local script.mjs",
    "cp .env.example .env && npx prisma generate",
    # 秘密ではないファイル
    "cat .env.example",
    "cat k8s/secret.enc.yaml",
    "cat k8s/config.env",
    "cat src/lib/env.ts",
    "cat ~/.ssh/id_ed25519.pub",
    "cat ~/.ssh/known_hosts",
    "ssh pi uptime",
    "ssh -i ~/.ssh/id_ed25519 pi 'systemctl status k3s'",
    "find . -name '*.ts' -exec head -5 {} +",
    "cat scripts/make-kubeconfig.sh",
    "cat ~/.kube/cache/discovery/x.json",
    "openssl genrsa -out server.key 2048",
    "openssl rsa -in server.key -out server-nopass.key",
    "openssl req -new -key server.key -out server.csr -subj /CN=x",
    # grep / sed / awk / jq の最初の引数はファイルではなくパターンやプログラム
    "git ls-files | grep -iE '(\\.env|\\.key$|kubeconfig|_rsa)'",
    "git log --format=%s | grep '^\\.env'",
    "grep -n kubeconfig README.md",
    "grep -m 1 kubeconfig README.md",
    "yq e '.env' k8s/kustomization.yaml",
    "openssl x509 -in server.pem -noout -subject",
    "sed -n '/\\.env/p' README.md",
    "awk '/.env.local/' README.md",
    "jq -r '.env' .claude/settings.json",
    'grep -q "^sops:" k8s/secret.enc.yaml',
    "grep -c 'ENC\\[AES256_GCM' k8s/secret.enc.yaml",
    "grep -rn AUTH_SECRET src",
    # 値を出さない kubectl / docker / gh
    "kubectl get secrets",
    "k get pods -o wide",
    "kubectl get secret fishing-app-secret -o name",
    "kubectl describe secret fishing-app-secret",
    "kubectl -n fishing get pods -o wide",
    "kubectl get configmap fishing-app-config -o yaml",
    "kubectl config view",
    "kubectl logs job/db-migrate --tail=50",
    "docker compose config --services",
    "docker compose config -q",
    "docker compose config --help",
    "docker inspect -f '{{.State.Health.Status}}' fishing-postgres",
    "docker image inspect fishing-app:latest",
    "gh auth status",
    "gh pr create --title x --body-file /tmp/body.md",
    "gh pr comment 1 --body 'cat .env.local や sops -d はしないこと'",
    "gh issue list --search sops",
    # 環境変数でも秘密ではないもの
    "env -u NODE_OPTIONS npm ci",
    "set -euo pipefail; npm test",
    "export FOO=bar",
    "printenv NODE_OPTIONS",
    "echo $PATH",
    'echo "$v"',
    # 秘密の話をしているだけの文字列
    "echo 'sops は使わない'",
    "git commit -F /tmp/msg.txt",
    "cat > /tmp/x.md <<'EOF'\nsops -d k8s/secret.enc.yaml と cat .env.local はしない\nEOF",
    "git log --oneline | head -5",
    "which sops",
    "command -v sops",
    # その他の普段のコマンド
    "npm run dev",
    "curl -s http://localhost:3000/api/healthz",
    "python3 -m unittest discover -s .agents/hooks",
    "echo 'unterminated",
]


class BashTest(unittest.TestCase):
    def test_block(self):
        for command in BLOCK:
            with self.subTest(command=command):
                self.assertIsNotNone(secret_guard.check_bash(command))

    def test_allow(self):
        for command in ALLOW:
            with self.subTest(command=command):
                self.assertIsNone(secret_guard.check_bash(command))


class CurlSessionCookieTest(unittest.TestCase):
    """Cookie を付けた curl でヘッダを出すと、作り直されたセッショントークンが会話に残る。"""

    def test_block_headers_with_cookie(self):
        for command in [
            "curl -b jar.txt -i http://localhost:3000/api/ports",
            "curl -s -b jar.txt -D - http://localhost:3000/api/ports",
            "curl -sv --cookie jar.txt http://localhost:3000/dashboard",
            "curl -b jar.txt -c jar.txt http://localhost:3000/api/ports",
            "curl --cookie=jar.txt --include http://localhost:3000/api/ports",
            "curl -bjar.txt --dump-header h.txt http://localhost:3000/",
            "curl -b jar.txt --cookie-jar jar.txt http://localhost:3000/api/ports",
            "curl -b jar.txt -I http://localhost:3000/api/ports",
            "curl -sIb jar.txt http://localhost:3000/api/ports",
            "curl -b jar.txt --head http://localhost:3000/api/ports",
            "curl -s -b jar.txt -w '%header{set-cookie}' http://localhost:3000/api/ports",
            "curl -s -b jar.txt -w'%{header_json}' http://localhost:3000/api/ports",
            "curl -s -b jar.txt --write-out '%{header_json}' http://localhost:3000/api/ports",
            "curl -s -b jar.txt --write-out=%header{set-cookie} http://localhost:3000/api/ports",
        ]:
            with self.subTest(command=command):
                self.assertIsNotNone(secret_guard.check_bash(command))

    def test_allow(self):
        for command in [
            "curl -s -b jar.txt -o /dev/null -w '%{http_code}\\n' http://localhost:3000/api/ports",
            "curl -sI https://example.com/",
            "curl -s -w '%header{content-type}' https://example.com/",
            "curl -s -b jar.txt --write-out '%{http_code}' http://localhost:3000/api/ports",
            "curl -i http://localhost:3000/healthz",
            "curl -s -b jar.txt -d 'q=-v' http://localhost:3000/api/ports",
        ]:
            with self.subTest(command=command):
                self.assertIsNone(secret_guard.check_bash(command))


class CurlSessionCookieEdgeTest(unittest.TestCase):
    def assert_blocked(self, commands):
        for command in commands:
            with self.subTest(command=command):
                self.assertIsNotNone(secret_guard.check_bash(command))

    def assert_allowed(self, commands):
        for command in commands:
            with self.subTest(command=command):
                self.assertIsNone(secret_guard.check_bash(command))

    def test_discarding_stdout_does_not_hide_stderr_or_files(self):
        self.assert_blocked([
            "curl -v -b jar.txt http://localhost:3000/ >/dev/null",
            "curl --verbose -b jar.txt http://localhost:3000/ > /dev/null",
            "curl -b jar.txt -c jar2.txt http://localhost:3000/ >/dev/null",
            "curl -b jar.txt -D h.txt http://localhost:3000/ >/dev/null",
            "curl -b jar.txt --trace t.txt http://localhost:3000/ >/dev/null",
            "curl -b jar.txt --trace-ascii - http://localhost:3000/ >/dev/null",
        ])

    def test_headers_sent_to_discarded_stdout_are_not_exposed(self):
        self.assert_allowed([
            "curl -i -b jar.txt http://localhost:3000/ >/dev/null",
            "curl -I -b jar.txt http://localhost:3000/ >/dev/null",
            "curl -b jar.txt -w '%{header_json}' http://localhost:3000/ >/dev/null",
        ])

    def test_values_and_operands_are_not_options(self):
        self.assert_allowed([
            "curl -b jar.txt -d -v http://localhost:3000/",
            "curl -b jar.txt --data-urlencode -v http://localhost:3000/",
            "curl -b jar.txt --json -i http://localhost:3000/",
            "curl -b jar.txt --form -c http://localhost:3000/",
            "curl -b jar.txt -- -v",
            "curl -b jar.txt -d '-w%{header_json}' http://localhost:3000/",
        ])

    def test_attached_write_out_and_cookie_header(self):
        self.assert_blocked([
            "curl -b jar.txt -sw'%header{set-cookie}' http://localhost:3000/",
            "curl -v -H 'Cookie: a=b' http://localhost:3000/",
            "curl -i --header 'cookie: a=b' http://localhost:3000/",
            "curl -i --header='Cookie: a=b' http://localhost:3000/",
            "curl -i -H'Cookie: a=b' http://localhost:3000/",
        ])
        self.assert_allowed(["curl -i -H 'Accept: text/html' http://localhost:3000/"])


class GlobTest(unittest.TestCase):
    """シェルのグロブは cwd で実際に展開して判断する。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.cwd = Path(self._tmp.name)
        (self.cwd / ".env.local").write_text("X=1\n")
        (self.cwd / ".env.example").write_text("X=\n")
        (self.cwd / "k8s").mkdir()
        (self.cwd / "k8s" / "secret.enc.yaml").write_text("sops:\n")
        (self.cwd / "k8s" / "config.env").write_text("A=1\n")

    def tearDown(self):
        self._tmp.cleanup()

    def test_glob_matching_a_secret_file_is_blocked(self):
        self.assertIsNotNone(secret_guard.check_bash("cat .env*", cwd=str(self.cwd)))

    def test_glob_matching_only_safe_files_is_allowed(self):
        self.assertIsNone(secret_guard.check_bash("cat k8s/*", cwd=str(self.cwd)))
        self.assertIsNone(secret_guard.check_bash("cat .env.ex*", cwd=str(self.cwd)))

    def test_star_does_not_match_dotfiles(self):
        self.assertIsNone(secret_guard.check_bash("cat *", cwd=str(self.cwd)))

    def test_pattern_that_glob_cannot_compile_does_not_crash(self):
        # Python 3.9 の fnmatch は逆順の範囲で re.error を投げる。過去に実際に流れた grep で起きた
        self.assertIsNone(secret_guard.check_bash("grep -rn '[g-c]' k8s", cwd=str(self.cwd)))
        self.assertIsNotNone(secret_guard.check_bash("cat '[g-c]' .env.local", cwd=str(self.cwd)))


class IsSecretFileCaseTest(unittest.TestCase):
    """APFS などは大文字小文字を区別しない。名前の大文字を変えても止める（#596）。"""

    LOWER = [".env", ".env.local", "server.key", "cert.pem", "bundle.p12", "bundle.pfx", "id_rsa", "id_ed25519", "deploy_rsa", ".npmrc", ".netrc", "credentials"]
    SAFE = [".env.example", ".env.sample", ".env.template", ".env.dist"]

    def test_小文字で止める名前は大文字や混在でも止める(self):
        for name in self.LOWER:
            for variant in (name.upper(), name.title()):
                with self.subTest(name=variant):
                    self.assertTrue(secret_guard.is_secret_file(variant))
                    self.assertTrue(secret_guard.is_secret_file("/Users/someone/proj/" + variant))

    def test_Secrets_YAMLも止める(self):
        self.assertTrue(secret_guard.is_secret_file("k8s/Secrets.YAML"))

    def test_大文字を足しても通す名前は通したまま(self):
        for name in self.SAFE:
            for variant in (name, name.upper(), name.title()):
                with self.subTest(name=variant):
                    self.assertFalse(secret_guard.is_secret_file(variant))

    def test_暗号化済みの名前は今まで通り通す(self):
        self.assertFalse(secret_guard.is_secret_file("k8s/secret.enc.yaml"))

    def test_ENCが大文字の名前は暗号化済みとみなさず止める(self):
        self.assertTrue(secret_guard.is_secret_file("k8s/secret.ENC.yaml"))

    def test_Readでも大文字の名前を止める(self):
        for path in [".ENV", "ID_RSA", "Server.KEY"]:
            with self.subTest(path=path):
                self.assertIsNotNone(secret_guard.check_read({"file_path": path}))


class IsSecretDirectoryCaseTest(unittest.TestCase):
    """ディレクトリ名も大文字小文字を区別しない FS で素通りさせない（#596）。"""

    DIRS = [".ssh", ".kube", ".gnupg", "age", "sops/age"]
    NOT_SECRET = [".config", "agenda", ".sshd", "kube", "src"]

    def test_小文字で止めるディレクトリは大文字や混在でも止める(self):
        for name in self.DIRS:
            for variant in (name, name.upper(), name.title(), name.swapcase()):
                with self.subTest(name=variant):
                    self.assertTrue(secret_guard.is_secret_directory("/Users/someone/" + variant))
                    self.assertTrue(secret_guard.is_secret_directory("/Users/someone/" + variant + "/"))

    def test_Readでも大文字のディレクトリを止める(self):
        for path in ["/Users/someone/.SSH", "/Users/someone/.Kube/", "/Users/someone/.config/SOPS/AGE"]:
            with self.subTest(path=path):
                self.assertIsNotNone(secret_guard.check_read({"file_path": path}))

    def test_大文字のkube配下のファイルも止める(self):
        for path in ["/home/pi/.KUBE/fishing-ci.yaml", "/home/pi/.Kube/config"]:
            with self.subTest(path=path):
                self.assertTrue(secret_guard.is_secret_file(path))

    def test_通す名前は大文字にしても通したまま(self):
        for name in self.NOT_SECRET:
            for variant in (name, name.upper()):
                with self.subTest(name=variant):
                    self.assertFalse(secret_guard.is_secret_directory("/Users/someone/" + variant))
        for path in ["~/.kube/cache/discovery/x.json", "~/.KUBE/CACHE/discovery/x.json", "~/.Kube/http-cache/x"]:
            with self.subTest(path=path):
                self.assertFalse(secret_guard.is_secret_file(path))


class IsSecretPathSuffixCaseTest(unittest.TestCase):
    """パス末尾で見る名前（SECRET_PATH_SUFFIXES）も、大文字小文字を区別しない FS で素通りさせない（#596）。"""

    SUFFIXES = ["rancher/k3s/k3s.yaml", "sops/age/keys.txt", "gh/hosts.yml", ".docker/config.json", ".aws/credentials", ".aws/config"]
    NOT_SECRET = ["sops/age/keys.txt.bak", "gh/hosts.yml.example", "my.docker/config.json.txt", "aws/config", "sops/keys.txt"]

    def test_小文字で止める末尾は大文字や混在でも止める(self):
        for name in self.SUFFIXES:
            for variant in (name, name.upper(), name.title(), name.swapcase()):
                with self.subTest(name=variant):
                    self.assertTrue(secret_guard.is_secret_file("/Users/someone/.config/" + variant))

    def test_Readでも大文字の末尾を止める(self):
        for path in ["/Users/someone/.config/SOPS/AGE/keys.txt", "/Users/someone/.AWS/Credentials", "~/.Docker/Config.JSON"]:
            with self.subTest(path=path):
                self.assertIsNotNone(secret_guard.check_read({"file_path": path}))

    def test_Bashのcatでも大文字の末尾を止める(self):
        self.assertIsNotNone(secret_guard.check_bash("cat ~/.config/SOPS/AGE/KEYS.TXT"))

    def test_通す名前は大文字にしても通したまま(self):
        for name in self.NOT_SECRET:
            for variant in (name, name.upper()):
                with self.subTest(name=variant):
                    self.assertFalse(secret_guard.is_secret_file("/Users/someone/" + variant))


class KubectlResourceCaseTest(unittest.TestCase):
    """kubectl はリソース名を小文字にして解決する。大文字で書いても止める（#616）。"""

    def test_大文字や混在のSecretも止める(self):
        for resource in ["secret", "SECRET", "Secret", "SECRETS", "Secrets", "SeCrEt/x", "SECRET.v1", "pods,SECRET"]:
            with self.subTest(resource=resource):
                self.assertIsNotNone(secret_guard.check_bash(f"kubectl get {resource} x -o yaml"))

    def test_kの別名でも止める(self):
        self.assertIsNotNone(secret_guard.check_bash("k get SECRET -o json"))

    def test_Secret以外は大文字でも通す(self):
        for resource in ["pods", "PODS", "Pod", "SECRETARY", "Deployment"]:
            with self.subTest(resource=resource):
                self.assertIsNone(secret_guard.check_bash(f"kubectl get {resource} -o yaml"))

    def test_値を出さない形は大文字でも通す(self):
        self.assertIsNone(secret_guard.check_bash("kubectl get SECRET -n fishing"))
        self.assertIsNone(secret_guard.check_bash("kubectl get SECRET -o name"))


class FindIgnoreCaseGlobTest(unittest.TestCase):
    """find -iname / -ipath は大文字小文字を区別しない。大文字のグロブでも秘密に当たれば止める（#616）。"""

    def test_iname_ipathの大文字グロブは止める(self):
        for flag, pattern in [("-iname", ".E*"), ("-iname", "ID_R*"), ("-iname", "SERVER.K*"), ("-ipath", "*/.ENV*"), ("-iname", "KUBEC*")]:
            with self.subTest(flag=flag, pattern=pattern):
                self.assertIsNotNone(secret_guard.check_bash(f"find . {flag} '{pattern}' -exec cat {{}} \\;"))

    def test_区別するnameは大文字グロブを今まで通り通す(self):
        # bash の find -name は大文字小文字を区別する。`.E*` は `.env` に当たらない
        self.assertIsNone(secret_guard.check_bash("find . -name '.E*' -exec cat {} \\;"))

    def test_秘密に当たらないiname_は大文字でも通す(self):
        for pattern in ["README*", "*.MD", "PACKAGE.JSON", "SRC*"]:
            with self.subTest(pattern=pattern):
                self.assertIsNone(secret_guard.check_bash(f"find . -iname '{pattern}' -exec cat {{}} \\;"))

    def test_glob_hits_secretのignore_case(self):
        self.assertFalse(secret_guard.glob_hits_secret(".E*"))
        self.assertTrue(secret_guard.glob_hits_secret(".E*", ignore_case=True))
        self.assertFalse(secret_guard.glob_hits_secret("README*", ignore_case=True))


class FindWholenameRegexTest(unittest.TestCase):
    """find の -iwholename・-regex・-iregex も、秘密のファイル名に当たれば止める（#616）。"""

    EXEC = " -exec cat {} +"

    def run_hook(self, command):
        payload = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": "/tmp"}
        return subprocess.run([sys.executable, str(SCRIPT)], input=json.dumps(payload), capture_output=True, text=True, timeout=30)

    def test_iwholenameは大文字でも止める(self):
        for pattern in ["*/.ENV", "./.E*", "*/ID_R*", "*/SERVER.K*"]:
            with self.subTest(pattern=pattern):
                self.assertIsNotNone(secret_guard.check_bash(f"find . -iwholename '{pattern}'{self.EXEC}"))

    def test_wholenameは今まで通り止める(self):
        self.assertIsNotNone(secret_guard.check_bash(f"find . -wholename '*/.env'{self.EXEC}"))

    def test_regexは秘密の名前に当たれば止める(self):
        for pattern in [r".*\.env", r".*/\.env\..*", r".*/id_rsa", r".*/server\.key", r".*/\(\.env\|id_rsa\)", r".*/\.env.*"]:
            with self.subTest(pattern=pattern):
                self.assertIsNotNone(secret_guard.check_bash(f"find . -regex '{pattern}'{self.EXEC}"))

    def test_regexは大文字小文字を区別する(self):
        self.assertIsNone(secret_guard.check_bash(r"find . -regex '.*/\.ENV' -exec cat {} +"))

    def test_iregexは大文字でも止める(self):
        for pattern in [r".*/\.ENV", r".*/ID_RSA", r".*/SERVER\.KEY"]:
            with self.subTest(pattern=pattern):
                self.assertIsNotNone(secret_guard.check_bash(f"find . -iregex '{pattern}'{self.EXEC}"))

    def test_regextypeを変えた拡張正規表現も止める(self):
        self.assertIsNotNone(secret_guard.check_bash(r"find . -regextype posix-extended -regex '.*/(\.env|id_rsa)' -exec cat {} +"))

    def test_秘密と無関係な検索は通す(self):
        for command in [
            "find . -name '*.ts' -exec cat {} +",
            r"find src -regex '.*\.tsx' -exec cat {} +",
            r"find src -iregex '.*\.TSX' -exec cat {} +",
            "find src -iwholename '*/README*' -exec cat {} +",
            r"find . -regex '.*/package\.json' -exec cat {} +",
        ]:
            with self.subTest(command=command):
                self.assertIsNone(secret_guard.check_bash(command))

    def test_壊れた正規表現で落ちない(self):
        self.assertIsNone(secret_guard.check_bash("find . -regex '*(' -exec cat {} +"))

    def test_hookをstdinのJSONで呼んでも止める(self):
        for command in [r"find . -regex '.*\.env' -exec cat {} +", "find . -iwholename '*/.ENV' -exec cat {} +", r"find . -iregex '.*/ID_RSA' -exec cat {} +"]:
            with self.subTest(command=command):
                self.assertEqual(self.run_hook(command).returncode, 2)

    def test_POSIX文字クラスの正規表現でもstderrに警告を出さない(self):
        result = self.run_hook(r"find src -regex '.*/[[:alpha:]]*\.tsx' -exec cat {} +")
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))

    def test_hookをstdinのJSONで呼んで普通のfindは通す(self):
        result = self.run_hook(r"find src -regex '.*\.tsx' -exec cat {} +")
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))


class FindStartPointTest(unittest.TestCase):
    """find の開始点に秘密のファイル名を直接書く形も止める（#616）。名前の旗を使わないので旗の判定では見えない。"""

    EXEC = " -exec cat {} +"

    def run_hook(self, command):
        payload = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": "/tmp"}
        return subprocess.run([sys.executable, str(SCRIPT)], input=json.dumps(payload), capture_output=True, text=True, timeout=30)

    def test_開始点の秘密のファイル名は止める(self):
        for start in [".env", "./config/.env.production", ".ENV", "./sub/ID_RSA", "k8s/secret.yaml", "server.key"]:
            with self.subTest(start=start):
                self.assertIsNotNone(secret_guard.check_bash(f"find {start}{self.EXEC}"))

    def test_複数の開始点のどれかが秘密なら止める(self):
        self.assertIsNotNone(secret_guard.check_bash(f"find src .env docs{self.EXEC}"))
        self.assertIsNotNone(secret_guard.check_bash(f"find src docs .env -type f{self.EXEC}"))

    def test_前置きの旗の後ろの開始点も止める(self):
        for flag in ["-L", "-H", "-P", "-L -H", "-D tree", "-O3", "-D tree -L", "-D tree -H", "-D tree -O3", "-D tree -D rates", "-L -D tree"]:
            with self.subTest(flag=flag):
                self.assertIsNotNone(secret_guard.check_bash(f"find {flag} .env{self.EXEC}"))

    def test_オプション終端の後ろの開始点も止める(self):
        for command in ["find -- .env", "find -L -- .env", "find -D tree -- .env", "find -- src .env"]:
            with self.subTest(command=command):
                self.assertIsNotNone(secret_guard.check_bash(f"{command}{self.EXEC}"))

    def test_開始点が秘密でなければ通す(self):
        for command in [
            "find . -name '*.ts' -exec cat {} +",
            "find src -type f -exec cat {} +",
            "find /tmp/x -exec ls {} +",
            "find .env.example -exec cat {} +",
            "find -L src docs -exec cat {} +",
            "find .envrc-docs -exec cat {} +",
            "find -D tree src -exec cat {} +",
            "find -D tree -L src -exec cat {} +",
            "find -- src -exec cat {} +",
            "find -- -newer .env -exec cat {} +",
        ]:
            with self.subTest(command=command):
                self.assertIsNone(secret_guard.check_bash(command))

    def test_旗より後ろの名前は開始点として見ない(self):
        # `-newer .env` などの値は開始点ではない。中身を出す形ではないので通す
        self.assertIsNone(secret_guard.check_bash("find src -newer .env -exec cat {} +"))

    def test_中身を出さないfindは通す(self):
        self.assertIsNone(secret_guard.check_bash("find .env -type f"))

    def test_hookをstdinのJSONで呼んでも止める(self):
        for command in ["find .env -exec cat {} +", "find -L ./config/.env.production -exec cat {} +", "find src .ENV -exec cat {} +"]:
            with self.subTest(command=command):
                self.assertEqual(self.run_hook(command).returncode, 2)

    def test_hookをstdinのJSONで呼んで普通のfindは通す(self):
        for command in ["find src -type f -exec cat {} +", "find .env.example -exec cat {} +"]:
            with self.subTest(command=command):
                result = self.run_hook(command)
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))


class ProgramCaseTest(unittest.TestCase):
    """APFS などはコマンド名の大文字小文字を区別しない。大文字で書いても止める（#616）。"""

    def test_programは小文字にそろえる(self):
        self.assertEqual(secret_guard.program("SOPS"), "sops")
        self.assertEqual(secret_guard.program("/usr/local/bin/Kubectl"), "kubectl")

    def test_大文字のコマンド名も止める(self):
        for command in [
            "SOPS -d k8s/secret.enc.yaml",
            "/usr/local/bin/Sops --version",
            "KUBECTL get secret x -o yaml",
            "CAT .env",
            "Head -n 3 .env",
            "SUDO sops -d x",
            "Find . -name '.env*' -exec Cat {} \\;",
        ]:
            with self.subTest(command=command):
                self.assertIsNotNone(secret_guard.check_bash(command))

    def test_秘密に関係しないコマンドは大文字でも通す(self):
        for command in ["LS -la", "Echo hello", "CAT README.md", "Git status", "echo SOPS KUBECTL", "grep SOPS README.md"]:
            with self.subTest(command=command):
                self.assertIsNone(secret_guard.check_bash(command))


class ReadTest(unittest.TestCase):
    def test_block(self):
        for path in ["/Users/someone/proj/.env.local", ".env", "/home/pi/.kube/config", "k8s/secret.yaml"]:
            with self.subTest(path=path):
                self.assertIsNotNone(secret_guard.check_read({"file_path": path}))

    # ディレクトリを指すと、その下の鍵やトークンの中身を読める
    def test_秘密のファイルが入るディレクトリも止める(self):
        for path in ["/Users/someone/.kube", "/Users/someone/.ssh/", "/Users/someone/.config/sops/age"]:
            with self.subTest(path=path):
                self.assertIsNotNone(secret_guard.check_read({"file_path": path}))

    def test_allow(self):
        for path in [".env.example", "/Users/someone/proj/src/lib/env.ts", "k8s/secret.enc.yaml"]:
            with self.subTest(path=path):
                self.assertIsNone(secret_guard.check_read({"file_path": path}))


class GrepTest(unittest.TestCase):
    def test_content_of_a_secret_file_is_blocked(self):
        self.assertIsNotNone(
            secret_guard.check_grep({"pattern": "AUTH", "path": ".env.local", "output_mode": "content"})
        )
        self.assertIsNotNone(
            secret_guard.check_grep({"pattern": "AUTH", "path": ".", "glob": ".env*", "output_mode": "content"})
        )
        self.assertIsNotNone(
            secret_guard.check_grep({"pattern": "AUTH", "glob": "**/.env.local", "output_mode": "content"})
        )

    def test_秘密のファイルが入るディレクトリも止める(self):
        self.assertIsNotNone(
            secret_guard.check_grep({"pattern": "server", "path": "/Users/someone/.kube", "output_mode": "content"})
        )

    # Python 3.9 の fnmatch は逆順の範囲で re.error を投げる。例外で素通りさせない
    def test_glob_that_cannot_compile_does_not_crash(self):
        self.assertIsNone(secret_guard.check_grep({"pattern": "A", "glob": "[g-c]", "output_mode": "content"}))

    def test_counts_and_file_names_are_allowed(self):
        for mode in ["count", "files_with_matches", None]:
            tool_input = {"pattern": "AUTH", "path": ".env.local"}
            if mode:
                tool_input["output_mode"] = mode
            with self.subTest(mode=mode):
                self.assertIsNone(secret_guard.check_grep(tool_input))

    def test_content_of_normal_files_is_allowed(self):
        self.assertIsNone(
            secret_guard.check_grep({"pattern": "AUTH_SECRET", "path": "src", "output_mode": "content"})
        )


class HookProtocolTest(unittest.TestCase):
    """Claude Code から呼ばれる形（stdin の JSON と終了コード）で動かす。"""

    def run_hook(self, stdin):
        return subprocess.run(
            [sys.executable, str(SCRIPT)], input=stdin, capture_output=True, text=True, timeout=30
        )

    def test_blocked_command_exits_2_with_reason_on_stderr(self):
        payload = {"tool_name": "Bash", "tool_input": {"command": "cat .env.local"}, "cwd": "/tmp"}
        result = self.run_hook(json.dumps(payload))
        self.assertEqual(result.returncode, 2)
        self.assertIn("secret_guard", result.stderr)
        self.assertIn(".env.local", result.stderr)
        self.assertEqual(result.stdout, "")

    def test_allowed_command_exits_0_silently(self):
        payload = {"tool_name": "Bash", "tool_input": {"command": "npm test"}, "cwd": "/tmp"}
        result = self.run_hook(json.dumps(payload))
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))

    def test_read_and_grep_are_checked(self):
        read = {"tool_name": "Read", "tool_input": {"file_path": "/x/.env.local"}}
        self.assertEqual(self.run_hook(json.dumps(read)).returncode, 2)
        grep = {"tool_name": "Grep", "tool_input": {"pattern": "A", "path": ".env", "output_mode": "content"}}
        self.assertEqual(self.run_hook(json.dumps(grep)).returncode, 2)

    def test_other_tools_are_ignored(self):
        payload = {"tool_name": "Write", "tool_input": {"file_path": ".env.local", "content": "X=1"}}
        self.assertEqual(self.run_hook(json.dumps(payload)).returncode, 0)

    def test_broken_input_is_a_visible_non_blocking_error(self):
        # 2 は「止める」の意味になるので、入力が壊れているときは 1 で知らせる
        result = self.run_hook("not json")
        self.assertEqual(result.returncode, 1)
        self.assertIn("secret_guard", result.stderr)


class AntigravityHookProtocolTest(unittest.TestCase):
    """Antigravity の PreToolUse（toolCall JSON -> stdout JSON + exit 0）で動かす。"""

    def run_hook(self, payload: dict) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, str(SCRIPT)], input=json.dumps(payload), capture_output=True, text=True, timeout=30
        )

    def test_blocked_run_command_returns_deny_decision(self):
        payload = {
            "hookEventName": "PreToolUse",
            "cwd": "/tmp",
            "toolCall": {"name": "run_command", "args": {"CommandLine": "cat .env.local"}},
        }
        result = self.run_hook(payload)
        self.assertEqual(result.returncode, 0)
        body = json.loads(result.stdout)
        self.assertEqual(body["decision"], "deny")
        self.assertIn("secret_guard", body["reason"])
        self.assertIn(".env.local", body["reason"])

    def test_allowed_run_command_exits_0_silently(self):
        payload = {
            "hookEventName": "PreToolUse",
            "cwd": "/tmp",
            "toolCall": {"name": "run_command", "args": {"CommandLine": "npm test"}},
        }
        result = self.run_hook(payload)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))

    def test_read_file_and_grep_search_are_checked(self):
        read_payload = {
            "hookEventName": "PreToolUse",
            "toolCall": {"name": "read_file", "args": {"Path": "/x/.env.local"}},
        }
        read_res = self.run_hook(read_payload)
        self.assertEqual(read_res.returncode, 0)
        self.assertEqual(json.loads(read_res.stdout)["decision"], "deny")

        grep_payload = {
            "hookEventName": "PreToolUse",
            "toolCall": {"name": "grep_search", "args": {"SearchPath": ".env", "Query": "AUTH"}},
        }
        grep_res = self.run_hook(grep_payload)
        self.assertEqual(grep_res.returncode, 0)
        self.assertEqual(json.loads(grep_res.stdout)["decision"], "deny")

    def test_grep_search_with_undocumented_args_is_still_blocked(self):
        """grep_search の引数は SearchPath・Query・IsRegex・CaseInsensitive・Includes・MatchPerLine だけ。

        出典: https://antigravity.google/docs/hooks/ の Supported tools（2026-11-22 に確認）と、
        agy 1.5.14 での実測（PR #450 のレビュー）。FilesOnly のような仕様に無い引数を付けても、
        秘密のファイルの行を出す検索は止める。
        """
        payload = {
            "hookEventName": "PreToolUse",
            "toolCall": {"name": "grep_search", "args": {"SearchPath": ".env", "Query": "AUTH", "FilesOnly": True}},
        }
        result = self.run_hook(payload)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stdout)["decision"], "deny")

    def test_grep_search_includes_and_view_file_absolute_path_are_checked(self):
        """出典: https://antigravity.google/docs/hooks/ （grep_search の Includes、view_file の AbsolutePath）。"""
        for args, tool in (
            ({"SearchPath": "/repo", "Query": "AUTH", "Includes": [".env*"]}, "grep_search"),
            ({"AbsolutePath": "/repo/.env.local"}, "view_file"),
        ):
            with self.subTest(tool=tool):
                result = self.run_hook({"hookEventName": "PreToolUse", "toolCall": {"name": tool, "args": args}})
                self.assertEqual(result.returncode, 0)
                self.assertEqual(json.loads(result.stdout)["decision"], "deny")

if __name__ == "__main__":
    unittest.main()
