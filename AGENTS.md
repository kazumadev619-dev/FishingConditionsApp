# AGENTS.md

基本的な会話は日本語で。詳細は各 skill と docs/guides にあり、ここには複製しない。

## 守ること

- エラーは握りつぶさず根本原因を直す（コメントだけの catch も同じ）
- リンター設定（biome.json、.oxlintrc.json、eslint.config.*）は直接編集しない。Bash 経由や hook の無い環境でも同じ
- 関連が薄く見えるエラーも放置しない（対処するか、理由を明示して記録する）
- テストを通すためだけにテストを変えない（実装の誤りを疑う）

## 開発の工程と使う skill

| 工程 | 使うもの | 必須か推奨か | 誰が |
|---|---|---|---|
| 要件・設計・再開 | `grilling`（必要なら `domain-modeling` / `codebase-design`）。引き継ぎや現状の把握は `recall`。issue の前提は `issue-delivery` のステップ0で疑う | 推奨。不明点はエージェントが決めず、ユーザーに確認する | 実装者 |
| 実装 | `mattpocock-skills:tdd`。不具合は `diagnosing-bugs` | 推奨。高リスク箇所は必須 | 実装者 |
| 実証 | `mutation-test`、`run-app-locally`（起動して確かめる）、`blast-radius`（diff 外の影響）、`benchmark-checklist`（性能）、`updating-dependencies`（依存）。手順は `issue-delivery` のステップ3 | テストや CI のガードを書いたら `mutation-test` は必須 | 実装者 |
| レビュー | OCR delegate と `mattpocock-skills:code-review` は自分で。`pr-verifier` と `test-review` は別のエージェント（`issue-delivery` のステップ4）。マージの可否は `merge-readiness` | 必須。`test-review` は条件つき。投稿は明示承認のあと | 実装者と別のエージェント |
| PR とマージ | `github-push-pr`。PR はレビューの前に作る | 必須。マージはオーナーの指示を待つ | 実装者（マージはオーナー） |
| 昇格・本番の確認 | `issue-delivery` のステップ6 | 必須 | オーナーの指示のもとで実装者 |

文章を書くときは `yomiyasu` を使う。表の skill のうちオーナーの全体設定にあるもの（`grilling`、`mattpocock-skills:*`、`yomiyasu`）が無い環境では、同じ目的の手順を自分で行い、無いことを理由に止まらない。

コードレビューは open-code-review の delegate モード（API キーが無いため。Claude Code は `open-code-review:delegate-review`）。

## テストと仕様

- テストを書く・直す前に `docs/guides/testing-policy.md` を読む。期待値は仕様から決め、根拠が無ければ書く前にユーザーに確認する
- 内部の呼び出し回数や private の値は検証しない（回数が仕様なら可）。モックは外へ出る副作用だけ。方針は新しく書く・変更するテストに適用する
- 高リスク箇所（同 7節）の反証テストは、fork ではない別のエージェントに頼む。一覧の外に同じ役割のファイルを作ったら一覧を見直す
- 「仕様（正）」の文書（`docs/reference/`）と実装が違えば、実装の誤りとして扱う。仕様を変える PR は、テストの期待値も同じ PR で直す
- コミットのチケット番号が無ければ省略する（推測で付けない）

## 参照

- 文書の索引: `docs/README.md`
- issue と PR の扱い: `docs/agents/issue-tracker.md`。triage ラベル: `docs/agents/triage-labels.md`（AI factory の `agent:*` とは混ぜない）
- ドメイン文書の読み方: `docs/agents/domain.md`
