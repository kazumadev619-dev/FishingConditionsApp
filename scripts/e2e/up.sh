#!/usr/bin/env bash
# E2E 用の環境を、この worktree の中に立てる（docs/guides/e2e-env.md）。
#   npm run e2e:up      Go のイメージを作る → 立てる → goose で表を作る → seed → E2E ユーザー → ビルド → アプリ起動 → 待つ
#   npm run e2e:down    片付ける
#
# 接続先・ポート・PID は .e2e/state.env に書く（git 管理外）。worktree ごとに別のプロジェクト名と
# 空きポートを使うので、複数の worktree で同時に立てても衝突しない。
# E2E_DATABASE_URL と E2E_REDIS_URL が両方あるときは、compose を使わずそのサービスに接続する
# （CI の service container 用。使い捨てで、localhost / 127.0.0.1 のものだけ）。
# SKIP_BUILD=1 で、既にある .next をそのまま使う。E2E_APP_PORT でアプリのポートを固定できる。
# 失敗・中断（Ctrl-C を含む）したときは、ログを出してから自分で片付ける。
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD
STATE=.e2e/state.env

# 本番や共有の DB に向けてしまう事故を防ぐ。.e2e を作る前に、2つの URL を1つずつ判定する
if [ -n "${E2E_DATABASE_URL:-}" ] && [ -n "${E2E_REDIS_URL:-}" ]; then
  COMPOSE=0
  node scripts/e2e/assert-local.mjs "$E2E_DATABASE_URL" "$E2E_REDIS_URL"
else
  COMPOSE=1
fi

# 表を作る Go（Fishing-api）の版。型の生成と同じ固定コミットを使う（docs/guides/fishing-api-types.md）。
# ブランチ名でも docker build は通ってしまい、中身があとから変わるので、先に形を確かめる
API_SHA=$(cat openapi/fishing-api.lock)
[[ $API_SHA =~ ^[0-9a-f]{40}$ ]] || { echo "openapi/fishing-api.lock には 40 桁のコミット SHA を 1 つだけ書く" >&2; exit 1; }

[ -f "$STATE" ] && bash scripts/e2e/down.sh
mkdir -p .e2e

READY=0
# shellcheck disable=SC2329  # trap から呼ばれる
cleanup() {
  [ "$READY" = 1 ] && return
  echo "up に失敗した。ログの末尾を出してから片付ける" >&2
  for f in api-image migrate build app stub; do
    [ -f ".e2e/$f.log" ] && { echo "=== .e2e/$f.log ===" >&2; tail -n 30 ".e2e/$f.log" >&2; }
  done
  bash scripts/e2e/down.sh
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

PROJECT=fishing-e2e-$(printf %s "$ROOT" | shasum | cut -c1-8)
echo "PROJECT=$PROJECT" > "$STATE"
echo "COMPOSE=$COMPOSE" >> "$STATE"

# 本番と同じ Dockerfile で作る。同じ版のイメージがあれば作らない（配布元に問い合わせない）。ほかの worktree も使うので、down では消さない
API_IMAGE=fishing-e2e-api:$API_SHA
docker image inspect "$API_IMAGE" > /dev/null 2>&1 || docker build -t "$API_IMAGE" "https://github.com/kazumadev619-dev/Fishing-api.git#$API_SHA" > .e2e/api-image.log 2>&1

# /migrate は localhost 以外へ TLS なしでは繋がないので、DB が localhost に見えるネットワークで動かす
if [ "$COMPOSE" = 1 ]; then
  C=(docker compose -p "$PROJECT" -f scripts/e2e/docker-compose.yml)
  "${C[@]}" up -d --wait
  DATABASE_URL=postgresql://e2e:e2e@127.0.0.1:$("${C[@]}" port postgres 5432 | sed 's/.*://')/e2e
  REDIS_URL=redis://127.0.0.1:$("${C[@]}" port redis 6379 | sed 's/.*://')
  MIGRATE_NETWORK=container:$("${C[@]}" ps -q postgres)
  MIGRATE_URL=postgresql://e2e:e2e@127.0.0.1:5432/e2e
else
  DATABASE_URL=$E2E_DATABASE_URL
  REDIS_URL=$E2E_REDIS_URL
  MIGRATE_NETWORK=host
  MIGRATE_URL=$DATABASE_URL
fi

# 空きポートを OS に選ばせる（アプリとスタブ）
read -r APP_PORT STUB_PORT < <(node scripts/e2e/free-ports.mjs 2)
# 実キーで地図を出すときだけ、リファラ制限で許可されたポートに固定する（docs/guides/chrome-visual-check.md）。
# 同じ worktree の先客（npm run dev の 3000 など）は owns_port では見分けられないので、起動の前に空きを確かめる
if [ -n "${E2E_APP_PORT:-}" ]; then
  APP_PORT=$E2E_APP_PORT
  node --input-type=module -e "const { isFree } = await import('./scripts/e2e/free-ports.mjs'); process.exit((await isFree(Number(process.argv[1]))) ? 0 : 1)" "$APP_PORT" \
    || { echo "E2E_APP_PORT=$APP_PORT は使用中（npm run dev などを止めてから流す）" >&2; exit 1; }
fi
# アプリは localhost で名乗る。Auth.js はログイン後の転送先を localhost で作るので、127.0.0.1 だと
# Cookie が届かない（ブラウザは 127.0.0.1 と localhost を別のホストとして扱う）
APP_URL=http://localhost:$APP_PORT
{
  echo "DATABASE_URL=$DATABASE_URL"
  echo "REDIS_URL=$REDIS_URL"
  echo "APP_PORT=$APP_PORT"
  echo "STUB_PORT=$STUB_PORT"
  echo "APP_URL=$APP_URL"
  echo "STUB_URL=http://127.0.0.1:$STUB_PORT"
  # Playwright がこれを見て、流すテストを選ぶ（playwright.config.ts）。地図はキーと Map ID の両方が要る
  echo "MAPS_KEY_SET=$([ -n "${E2E_MAPS_KEY:-}" ] && [ -n "${E2E_MAPS_MAP_ID:-}" ] && echo 1 || echo 0)"
} >> "$STATE"

# --rm でも、作成と開始の間で中断するとコンテナが残る。名前を付けて down.sh で消す。
# state.env を失った残りともぶつからないよう、ここでも先に消す
docker rm -f "$PROJECT-migrate" > /dev/null 2>&1 || true
DATABASE_URL_DIRECT=$MIGRATE_URL docker run --rm --name "$PROJECT-migrate" --network "$MIGRATE_NETWORK" -e DATABASE_URL_DIRECT \
  --entrypoint /migrate "$API_IMAGE" > .e2e/migrate.log 2>&1
DATABASE_URL=$DATABASE_URL node --import tsx/esm prisma/seed.ts > /dev/null
DATABASE_URL=$DATABASE_URL node scripts/e2e/seed-users.mjs

STUB_HOST=127.0.0.1 STUB_PORT=$STUB_PORT nohup node scripts/perf/stub.mjs > .e2e/stub.log 2>&1 &
echo "STUB_PID=$!" >> "$STATE"
for _ in $(seq 1 20); do
  curl -sf "http://127.0.0.1:$STUB_PORT/__stats" > /dev/null && break
  sleep 0.5
done
curl -sf "http://127.0.0.1:$STUB_PORT/__stats" > /dev/null || { echo "スタブが起動しない" >&2; exit 1; }

AUTH_SECRET=$(node -e 'import("./scripts/e2e/users.mjs").then((m) => process.stdout.write(m.E2E_AUTH_SECRET))')
# シェルにある本物のキーが混ざらないよう、空の環境から必要な値だけを渡す。
# Google Maps のキーは既定で空（ブラウザが Google に出る経路を作らない）。初期化の失敗の画面を試すときは
# E2E_MAPS_KEY / E2E_MAPS_MAP_ID にダミーを渡す（e2e/map-init-failure.spec.ts が Maps JS への要求を差し替える）
app_env=(
  env -i "PATH=$PATH" "HOME=$HOME" NEXT_TELEMETRY_DISABLED=1 TZ=Asia/Tokyo
  "DATABASE_URL=$DATABASE_URL" "REDIS_URL=$REDIS_URL" LOG_LEVEL=warn
  "AUTH_SECRET=$AUTH_SECRET" "AUTH_URL=$APP_URL" "NEXTAUTH_URL=$APP_URL" AUTH_TRUST_HOST=true
  AUTH_GOOGLE_ID=e2e-dummy AUTH_GOOGLE_SECRET=e2e-dummy
  OPENWEATHERMAP_API_KEY=e2e-dummy GOOGLE_MAPS_API_KEY=e2e-dummy
  RESEND_API_KEY=re_e2e_dummy EMAIL_FROM=noreply@example.test
  "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=${E2E_MAPS_KEY:-}" "NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID=${E2E_MAPS_MAP_ID:-}"
)

[ "${SKIP_BUILD:-0}" = 1 ] || "${app_env[@]}" npx --no-install next build > .e2e/build.log 2>&1

# npx を挟まない。挟むと APP_PID が npx になり、down の kill が next-server に届かない（#629）
nohup "${app_env[@]}" "NODE_OPTIONS=--import $ROOT/scripts/perf/redirect-upstream.mjs" \
  "PERF_STUB_ORIGIN=http://127.0.0.1:$STUB_PORT" \
  node_modules/.bin/next start -H localhost -p "$APP_PORT" > .e2e/app.log 2>&1 &
echo "APP_PID=$!" >> "$STATE"

# /healthz が返っても、返したのが自分のアプリとは限らない（別の worktree のアプリがそのポートにいると、
# 自分のアプリは EADDRINUSE で死んでいても、curl はそちらに届く）。次の2つで確かめる。
#   1. 自分が起動したアプリの PID が生きている（EADDRINUSE なら next-server は
#      自分で終わるが、この判定の時点ではまだ動いていることがある）
#   2. lsof でそのポートの待ち受けを引けるなら、作業ディレクトリがこの worktree のものがある。
#      Linux の lsof は next-server を引けないので（理由は down.sh）、1 だけで判断する
owns_port() {
  kill -0 "$(grep '^APP_PID=' "$STATE" | cut -d= -f2)" 2> /dev/null || return 1
  pids=$(lsof -ti "tcp:$APP_PORT" -sTCP:LISTEN 2> /dev/null || true)
  [ -z "$pids" ] && return 0
  for pid in $pids; do
    lsof -a -p "$pid" -d cwd -Fn 2> /dev/null | grep -qx "n$PWD" && return 0
  done
  return 1
}
for _ in $(seq 1 60); do
  if curl -sf "$APP_URL/healthz" > /dev/null; then
    owns_port || { echo "$APP_PORT で待ち受けているのが、この worktree のアプリではない（別のものがそのポートを使っている）" >&2; exit 1; }
    READY=1
    echo "起動した: $APP_URL （スタブのポート: ${STUB_PORT}。状態は .e2e/state.env）"
    exit 0
  fi
  sleep 1
done
echo "60 秒待ったが /healthz が返らない" >&2
exit 1
