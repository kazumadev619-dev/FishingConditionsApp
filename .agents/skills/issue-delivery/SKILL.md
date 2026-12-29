---
name: issue-delivery
description: GitHub issue を1本ずつ仕上げて本番まで届けるスキル。ユーザーが「次のissueをやろう」「他に対応すべきissueはある？」「#123を進めて」「並行して動かせるissueはある？」「本番に出して」「リリースして」「main にマージして」などと言ったとき、または issue を選ぶ・実装する・レビューさせる・develop から main へ昇格させるときに使う。commit/push/PR の書式そのものは github-push-pr スキルに従う。
---

# Issue を仕上げて本番へ届ける

## ステップ0: issue の前提を疑う（最重要）

**issue の本文は書かれた時点のスナップショットで、古くなっている。実装を始める前に必ず現状と突き合わせる。**

実例:

- #110「`npm outdated` が 50 パッケージ」→ 実際は 30 件。P1 として挙がっていた項目の多くが既に済んでいた
- #110「目標は `next 16.3.0`」→ 16.3.0 も脆弱性の対象範囲内で、そのまま上げても解消しなかった
- #129「リポジトリに既存のテスト基盤が無い。テストランナーの導入から必要」→ 別チケットで Vitest が既に入っており、CI でも走っていた

やること:

1. issue 本文の主張を1つずつコマンドで確認する（`npm outdated` / `grep` / 実際にファイルを読む）
2. ズレていたら**issue にコメントして現状を記録する**。黙って直さない。次に読む人が同じ調査をやり直すことになる
3. 完了条件が現状に合っているかも見る

## ステップ1: 着手順と並行可否を決める

複数を並行して進めるときは、**触るファイルが重ならないこと**を先に確認する。

```bash
# 進行中の PR が触っているファイル
gh pr view <N> --json files --jq '.files[].path'
```

重なっていなければ別ブランチで並行して進められる。重なっていたら順番に片付ける。

### 二重着手を防ぐ（複数セッション・エージェント並行時）

複数のセッションやエージェントが同じ待ち Issue を同時に拾うと、同じ作業のブランチ・worktree が 2 つ立つ。**着手する直前に「この Issue で作業を始めた」印を残す。**

1. 既に開いている PR（`gh pr list --search "#<N>"`）や直近の作業開始コメントが無いかを確かめる
2. **主な目印として、Issue の作業開始コメントにブランチ名を書く。** `/wayfinder` を使うときの Claim 手順は `gh issue edit <N> --add-assignee @me`。ただし、どのエージェントも同じ GitHub アカウントで `gh` を使うため、**assignee だけではオーナーが事前に付けた担当や別セッションと区別できない**
3. 別セッションの作業や、Orca bot が整理した issue から引き継ぐときは、先に [`recall`](../recall/SKILL.md) で現在地を復元する

優先の考え方:

- 本番に実害が出ているもの（P0）が最優先
- セキュリティ負債（P1）は「実際の露出」を調べてから優先度を判断する。advisory の深刻度だけで慌てない
- 依存更新のような広く影響するものは、**回帰テストを整えてから**やる

## ステップ2: 実装

**スコープを勝手に広げない。** 作業中に見つけた無関係な問題は、このブランチに混ぜず別 issue にする（ステップ5参照）。

設計・実装の原則（`pstack` より取り込み）:

- **足す前に引く**: 新しい抽象・フラグ・補助層を足す前に、不要な分岐・重複・死んだコードの削除で単純にできないかを先に見る
- **操作を冪等にする**: スクリプト・マイグレーション・シード・CI ステップを書く・直すときは、途中で失敗して再実行しても壊れず目標状態へ収束する作りにする

## ステップ3: 実証する

**「型チェックとビルドが通った」は検証ではない。壊れることを確かめて初めて検証になる。**

- **共通モジュール・認証・スコア・DB スキーマ・3リポジトリ契約に触れたとき**: [`blast-radius`](../blast-radius/SKILL.md) で diff 外の急所を洗い出し、実行して安全を証明する
- **性能改善や応答時間を主張するとき**: [`benchmark-checklist`](../benchmark-checklist/SKILL.md) の 7 問を実測で満たしてから報告する
- **長時間の作業や引き継ぎ時の経過記録**: 途中で中断・引き継ぎしうる作業では、実行したコマンド・判断理由・詰まった点を PR 本文や Issue コメントに段階的に残し、止まっても次の担当者やオーナーがそのまま引き継げる状態にする

### 回帰テストや CI ガードを書いたとき: 変異テスト

**REQUIRED SUB-SKILL:** `mutation-test`。手で書き換えて戻さず `mutate.py` を使う。レビュー指摘でテストを足したら、**変異テストをやり直す。**

### インフラを変えたとき: 実際に動かす

`deploy.yml` は PR では走らない（`push: branches: [main]` と `workflow_dispatch` のみ）。**本番が初回テストになる変更は、ローカルで実行して確かめる。**

```bash
# ワークフローの run: の中身を切り出して、ランナー相当の環境でそのまま流す。
# build ジョブは runs-on: ubuntu-26.04-arm（arm64）なので、--platform を合わせる
SCRATCH=$(mktemp -d)
cat > "$SCRATCH/step.sh" <<'SH'
set -euo pipefail
# ここにワークフローの run: の中身を貼る
SH
docker run --rm --platform linux/arm64 \
  -v "$SCRATCH":/scratch:ro -v "$PWD":/repo:ro ubuntu:26.04 bash /scratch/step.sh
```

k8s マニフェストは、CI がベースとのレンダリング差分をジョブサマリに出す。意図した行だけが変わっていることを確かめる。

### 外部の主張は自分で確かめる

advisory の影響範囲もライブラリの挙動も、**自分でコマンドを流して裏を取ってから報告する。**「メジャーじゃないから安全なはず」は根拠にならない。

## ステップ4: PR とレビュー

PR の作り方は `github-push-pr` スキルに従う。加えて:

コードを変える PR では、本文の3つの欄を [testing-policy の10節](../../../docs/guides/testing-policy.md#10-pr-本文の3つの欄)に沿って書く。

### develop へのマージでは issue は閉じない

自動クローズは `main` へのマージだけで起きる。`develop` 向け PR は `Refs #N` で書き、次の昇格で `Closes` にするか「この PR では閉じない」かを本文に書く（ステップ6の手がかりになる）。

### まず OCR（delegate モード）で diff を一通り読む

PR を出す前に、自分で open-code-review の delegate レビューをかける（手順は CLAUDE.md / AGENTS.md の「コードレビュー」）。API キーは要らない。

```bash
ocr delegate preview --format json --from origin/develop --to HEAD
ocr delegate rule --format json <reviewable_files のパス...>
```

- `reviewable_files` を全部 reviewed か skipped（理由つき）にする。狙いは**見落としたファイルを作らない**こと
- Critical/High は PR 前に直す。確信が持てない指摘は直さずに、次の pr-verifier に「確かめてほしい点」として渡す
- OCR は diff を読むだけで何も実行しない。**これで pr-verifier を省略しない**

### レビューは `pr-verifier` agent に worktree 隔離で投げる

守るべきルール（コミットしない、推測で指摘しない、秘密を出さない、報告の形）は `.agents/agents/pr-verifier.md` に書いてある。呼ぶ側が渡すのは次の3つだけ。

```
Agent(
  subagent_type: "pr-verifier",
  isolation: "worktree",
  prompt: "PR #<N>。本文で主張していること: 1) ... 2) ...。重点的に見てほしい観点: ...",
)
```

- **主張は番号付きで列挙する。** agent は報告の「PR 本文の主張の検証」で1つずつ判定を返す。自分の PR 本文の誤りや過少な記述はここで見つかる
- **`isolation: "worktree"` を付ける。** レビュアーは変異の注入や依存の入れ替えでファイルを書き換える
- 角度を変えて2本投げると噛み合う（例: セキュリティ + 型、インフラ + アーキテクチャ。テストの信頼性は `test-review` に任せる）
- 高リスク箇所のうち認証・認可、スコア計算、入力検証・レート制限（`docs/guides/testing-policy.md` の7節）を変えたときは、別エージェント（仕様と差分だけを渡した新しいエージェント。fork には頼まない。できれば別モデル）に、間違いを示すテストを差分で提案させる。取り込んだら、出典を PR 本文に書く（`pr-verifier` は検証が役目で、Write と Edit を持たず、コミットもしないので、提案役にしない）

`pr-verifier` が選べないとき（agent 定義を足したばかりのセッション、定義がまだ develop に無いブランチにいるとき、または別エージェント環境で `pr-verifier` 名が未解決のときなど）は、汎用サブエージェント（Claude Code なら `general-purpose`、Antigravity なら `self` の `Workspace: "branch"` / `"share"` 等）に「最初に `.agents/agents/pr-verifier.md` を Read し、frontmatter より下の本文に従う。使うツールは読み取りとコマンド実行だけ（編集・書き込み禁止）」と指示して投げる。**コマンド実行を持たない agent type（例: `everything-claude-code:architect` や `research`）には投げない。** `git fetch` もできず、推論だけのレポートが返ってくる。

**レビューが走っている間、本体の作業ツリーのブランチを切り替えない。** agent 定義や skill は作業ツリーのファイルから読まれるので、定義が無いブランチに切り替えると agent type が選べなくなる（切り替えた直後にレビューが停止したことがある。因果は断定できていない）。別のブランチを触る必要があれば、別の worktree で作業する。

```bash
W=$(mktemp -d)/wt
git worktree add "$W" <branch>
(cd "$W" && npm ci)   # husky のフックに要る。--no-verify で飛ばさない
# ... "$W" で編集・コミット・プッシュ
git worktree remove --force "$W"
```

本体の `node_modules` をリンクして `npm ci` を省く手もあるが、**lock ファイルが同じでも本体の `node_modules` が古いことがある**（別ブランチで `npm ci` したまま切り替えていた。lock は prisma 7.10.0 なのに 7.9.1 が入っていた）。リンクするなら先に本体で `npm ci` を流す。

エージェントが走っている間、**同じファイルを触らない**。別 issue を進めるか、衝突しない調査をする。

### テストやガードを足した・変えた PR は `test-review` をかける

順番は、実装者が `mutation-test`（ステップ3）→ 反証テストの取り込み（上の3つの高リスク箇所のとき）→ `pr-verifier` → その指摘への対応（ステップ5）→（下の条件のとき）`test-review`。テストが固まってから頼む。`test-review` の指摘で足したテストは、ステップ5のとおり `mutation-test` で確かめれば足りる。`test-review` に頼み直すのは、指摘と関係なくテストを変えたときだけ（そのときも新しいエージェントに頼む）。

- **必須**: テストまたは CI のガードを足した・変えた PR。高リスク箇所（`docs/guides/testing-policy.md` の7節）のパスを変えた PR
- **省いてよい**: 実行時の挙動もテストも変わらない PR（文書だけ、コメントだけ、など）。省いたら PR 本文に理由を書く
- **誰がやるか**: `test-review` の「注意」に従う（実装者とも `pr-verifier` とも別の新しいエージェント）
- **受け持ち**: `pr-verifier` は PR 本文の主張を実行して裏取りする。`test-review` はテストが退行を検知するかを調べる。報告は統合せず並べる（文書の受け持ちは ADR-009）

## ステップ5: 指摘への対応

1. **自分でコマンドを流して裏を取る。** エージェントの報告をそのまま信じない。実際に間違っていることもある
2. 本 PR のスコープ内なら直して、**変異テストをやり直す**
3. スコープ外の発見は**別 issue にする**。本文には再現手順と実際の出力を載せる
4. 直さないと判断した指摘は、**PR にその理由を書く**。黙って無視しない
5. 自分の PR 本文が間違っていた／過少だったら訂正コメントを入れる

## ステップ6: main へ昇格

`develop` に溜まった分をまとめて `main` へ。ここで初めて `Deploy` ワークフローが走る。

### 0. 仕様と実装を突き合わせる

昇格に含まれる差分が、「仕様（正）」の文書（`docs/reference/` のうち、冒頭の状態が「仕様（正）」のもの）の「対応する実装」に触れているときだけ行う（ADR-010）。仕様と実装を書いた担当とは別の新しいエージェントに、[`maintain-verification`](../maintain-verification/SKILL.md) のフェーズ 2（ソースとの突き合わせ）の手順で文書と実装を突き合わせてもらい、食い違いを一覧にする。文書の誤りは同じ昇格に含め、実装の誤りと、どちらか判断が要るものは、ユーザーに確認してから進める。

### 0.5 画面を Chrome で確かめる

`docs/guides/chrome-visual-check.md` の必須の項目（地図、狭い幅、コンソールのエラー）を、昇格する `develop` の commit で流す。地図は localhost:3000 で立てる（理由はガイドの「準備」）。結果は昇格 PR の本文に書く。不合格が出たら、昇格を止めるかをユーザーに確認する（#287 が開いている間の狭い幅の不合格は除く）。

### 1. 対象の issue を列挙する

```bash
git fetch origin && bash scripts/promotion-issues.sh
```

### 2. 閉じるものと閉じないものを分ける

列挙した issue ごとに、その issue を扱った develop 向け PR の本文を読む。

- PR 本文に「この PR では閉じない」「残りのタスク」「第1弾」と書いてある issue → **`Refs #N`**
- それ以外 → **`Closes #N`**

### 3. PR 本文の先頭をこの形で書く

```
Closes #129
Closes #133

Refs #110（残り: メジャー8件。完了条件が「メジャーは個別 PR」のため開けておく）
```

番号ごとにキーワードを付け（CI が確認する）、`Refs` には残す理由を括弧で書く。

```bash
gh pr create --base main --head develop --title "<まとめ> (#129 #133)" --body-file <本文> --assignee @me
```

### 4. マージ前に GitHub の認識を確かめる

`bash scripts/promotion-issues.sh <昇格 PR 番号>` の出力が、手順2で `Closes` にしたものと一致すること。`Refs` にした番号が入っていたら本文を直す。

### 5. ビルドと署名を見守り、Flux の反映を待って本番で確かめる

main の `deploy.yml` はビルドと署名だけで、本番には触れない（#555。設計は fishing-infra#12）。本番に出るのは、署名付きのタグが fishing-infra に取り込まれ、Flux が適用したあと。

```bash
gh run list --workflow=deploy.yml --limit 1
gh run watch <run-id>
```

1. `deploy.yml` が成功し、`fishing-app` と `fishing-app-migrator` に同じタグ（`sha-<7桁>-<run_number>-<run_attempt>`）が付き、署名されていること（run の Summary に digest が出る）。
   署名の失敗は、イメージが本番に出ないだけで本番は壊れない。原因を直して流し直す
2. fishing-infra の `Update images` が出すタグ更新の PR を、オーナーがマージする（オーナーの操作。ここでは待つだけ）
3. Flux の `fishing-app` 系の Kustomization が Ready になる（Pi への接続はオーナーの操作。権限が無ければ、オーナーに状態を聞く）

**Flux が新しいタグを適用するまでは、本番は旧版のまま。** `/healthz` などが 200 を返しても、この昇格が反映された証拠にならない。反映の確認は、本番のイメージのタグが新しいタグと同じであることを見てから行う。

反映のあと、本番で確かめるもの:

- `/healthz` が `{"status":"ok"}`、`/readyz` が `database` / `cache` ともに `ok`
- 未認証の `/api/ports` が 401
- この昇格に含まれる変更それぞれについて、変わったことが外から見える点（画面、ヘッダなど）

最後に手順2で `Closes` にした issue が CLOSED、`Refs` にした issue が OPEN のままであることを確かめる。

コミットが commitlint で落ちたら、メッセージをファイルに書き `npx --no-install commitlint < msg.txt` で確かめる（`echo` で流すと本文の検査が漏れる）。

## 秘密情報

- `sops` を Claude Code の `!` から実行しない（TTY が無くエディタが異常終了し、復号内容が会話ログへ出る。2026-09-12 に実際に事故った）
- 秘密の値をコマンドラインに渡さない。`npx dotenv -e .env.local -- <cmd>` の形を使う
- サブエージェントにも同じ制約を明示する（レビュアーが `.env.local` の中身を出力してしまったことがある）
- 上のうち機械的に見分けられるものは、PreToolUse hook（`.agents/hooks/secret_guard.py`）がコマンド実行・ファイル読み取り・検索の前に止める。止められたら書き方を変えて通そうとせず、値を出さない方法に切り替える。hook はうっかりを防ぐ網で、すべては見分けられない
