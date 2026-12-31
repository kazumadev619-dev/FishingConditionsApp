# ドキュメント索引

Fishing Conditions App のドキュメント一覧。目的から探せるように分類している。

## 地図（人向け）

何がどこにあるか。

- 仕様の正: [reference/](./reference/) のうち、冒頭の「状態」が「仕様（正）」の5文書（[scoring-algorithm.md](./reference/scoring-algorithm.md)、[authentication.md](./reference/authentication.md)、[api-error-handling.md](./reference/api-error-handling.md)、[api-integration.md](./reference/api-integration.md)、[observability.md](./reference/observability.md)）。実装と違えば、実装の誤りとして扱う（[ADR-010](./adr/010-spec-source-of-truth.md)）
- API の形（Fishing-api）は [openapi/fishing-api.yaml](../openapi/fishing-api.yaml)。データの形は [src/types/](../src/types/) と [prisma/migrations/](../prisma/migrations/)
- 説明（参考）: `reference/` のそのほかの文書（アーキテクチャ、認証の図解、Google Maps API、スコア計算のテストケースなど）。実装と違うときは実装が優先される
- 決めた理由: [adr/](./adr/)（なぜ A ではなく B を選んだか）
- 手順: [guides/](./guides/)（開発環境、Docker、CI、E2E。k8s は [../k8s/README.md](../k8s/README.md)）
- 測定の記録: [perf/](./perf/)（日付つき。後から書き換えない）
- 進捗と予定: [roadmap.md](./roadmap.md)

リンクにしたパスは、CI のリンク検査（`scripts/check-doc-links.mjs`）が実在を確かめる。

以降は、目的から文書を探す索引。

## 目的から探す

| 知りたいこと | 読むもの |
|-------------|---------|
| 開発環境を立ち上げたい | [guides/development.md](./guides/development.md) |
| Docker で動かしたい | [guides/docker.md](./guides/docker.md) |
| Kubernetes にデプロイしたい | [../k8s/README.md](../k8s/README.md) |
| CI が落ちた原因を知りたい | [guides/ci-cd.md](./guides/ci-cd.md) |
| PR の本文と Artifacts の書き方を知りたい | [guides/pr-description.md](./guides/pr-description.md)（ページの[ひな型](./guides/pr-description.html)） |
| 依存の自動更新（Renovate）の PR を扱いたい | [guides/renovate.md](./guides/renovate.md) |
| E2E 用の環境（DB・Redis・上流スタブ付き）を立てたい | [guides/e2e-env.md](./guides/e2e-env.md)（手順） ／ [adr/012-e2e-dev-env-per-worktree.md](./adr/012-e2e-dev-env-per-worktree.md)（選んだ理由） |
| Next から Go（Fishing-api）への中継の決まり（内部トークン、失敗の扱い）を知りたい | [reference/api-error-handling.md](./reference/api-error-handling.md#fishing-apigoへの中継) |
| Fishing-api（Go）の仕様から生成する型を更新したい | [guides/fishing-api-types.md](./guides/fishing-api-types.md) |
| 地図・狭い幅・コンソールのエラーを、Claude in Chrome で確かめたい（昇格前の確認） | [guides/chrome-visual-check.md](./guides/chrome-visual-check.md) |
| テストを書きたい | [guides/testing-policy.md](./guides/testing-policy.md)（方針） ／ [guides/development.md](./guides/development.md#テスト戦略)（置き場所・コマンド） |
| ルール・スキル・フックを複数のエージェントでどう共有しているかを知りたい | [adr/013-multi-agent-customizations.md](./adr/013-multi-agent-customizations.md) |
| 仕様の正がどこにあるかを知りたい | [adr/010-spec-source-of-truth.md](./adr/010-spec-source-of-truth.md) |
| テストの方針・基盤を選んだ理由を知りたい | [adr/009-testing-quality-policy.md](./adr/009-testing-quality-policy.md)（方針） ／ [adr/003-testing-strategy.md](./adr/003-testing-strategy.md)（ランナー） |
| システム全体の構成を知りたい | [reference/architecture.md](./reference/architecture.md) |
| 認証の仕組みを知りたい | [reference/authentication.md](./reference/authentication.md) ／ [図解](./reference/authentication-diagrams.md) |
| スコアの計算方法を知りたい | [reference/scoring-algorithm.md](./reference/scoring-algorithm.md) |
| スコア計算のテストケース（同値クラス・境界値。ID でテストを探せる）を知りたい | [reference/scoring-test-cases.md](./reference/scoring-test-cases.md) |
| スコア計算のカバレッジと変異テストの結果を知りたい | [perf/2026-11-22-scoring-coverage-mutation.md](./perf/2026-11-22-scoring-coverage-mutation.md) |
| 外部 API の仕様を知りたい | [reference/api-integration.md](./reference/api-integration.md) ／ [Google Maps](./reference/google-maps-api.md) |
| API エラーの扱い方と、エラーを正常・異常・想定外に分けた扱い（HTTP・ログ・リトライ・通知）を知りたい | [reference/api-error-handling.md](./reference/api-error-handling.md) |
| エラーの応答の決まり（3分類、RFC 9457、`type`、やり直し）を決めた理由を知りたい | [adr/014-error-response-contract.md](./adr/014-error-response-contract.md) |
| 画面でエラーをどこに、何と出すかを決めた理由を知りたい | [adr/015-screen-error-handling.md](./adr/015-screen-error-handling.md) |
| 主要 API の応答時間の実測と、測り方を知りたい | [perf/2026-11-22-api-baseline.md](./perf/2026-11-22-api-baseline.md)（記録の決まりは [perf/README.md](./perf/README.md)） |
| `/api/scores` の並列化・同時要求の相乗りの、直す前後の数値を知りたい | [perf/2026-11-22-scores-parallel-and-dedupe.md](./perf/2026-11-22-scores-parallel-and-dedupe.md) |
| 性能計測（Server-Timing）の対象を増やしたい／読み方を知りたい | [src/lib/serverTiming.ts](../src/lib/serverTiming.ts)（JSDoc） |
| 監視の構成と選定理由を知りたい | [adr/005-monitoring-platform.md](./adr/005-monitoring-platform.md) |
| アプリが何をどんな名前で計測しているか（トレース・メトリクス・ログの `trace_id`・スポット取得ログ）を知りたい | [reference/observability.md](./reference/observability.md) |
| 画面デザインの方針を知りたい | [adr/006-design-system.md](./adr/006-design-system.md) |
| 開発のツールチェーン（リンター・フォーマッター・フック）を選んだ理由を知りたい | [adr/001-harness-tooling.md](./adr/001-harness-tooling.md) |
| DB への接続が `sslmode=require` な理由を知りたい | [adr/004-db-tls-sslmode.md](./adr/004-db-tls-sslmode.md) |
| Codex 版 AI factory（Watcher）を削除した理由と、戻し方を知りたい | [adr/011-remove-codex-factory.md](./adr/011-remove-codex-factory.md) |
| なぜこの技術を選んだか知りたい | [adr/](./adr/) |
| 開発の進捗と今後の予定を知りたい | [roadmap.md](./roadmap.md) |

## ディレクトリの使い分け

新しいドキュメントを追加するときは、次の判定質問で置き場所を決める。

| ディレクトリ | 判定質問 | 例 |
|-------------|---------|-----|
| `guides/` | コマンドを打ちながら読むか？ | 開発環境構築、Docker 操作、CI の対処法 |
| `reference/` | 実装が何をしているか調べるために読むか？ 冒頭の「状態」が「仕様（正）」の文書は、テストの期待値の出どころで、実装と違えば実装の誤りとして扱う（[ADR-010](./adr/010-spec-source-of-truth.md)） | アーキテクチャ、認証仕様、スコア算出式 |
| `adr/` | なぜ A ではなく B を選んだかを説明しているか？ | ツールチェーン選定、ディレクトリ構成の決定 |
| `perf/` | 測った日・commit・条件つきの数値の記録か？ 記録は後から書き換えず、新しい日付のファイルを足す（[perf/README.md](./perf/README.md)） | パフォーマンス計測結果、カバレッジ・変異テストの結果 |
| `agents/` | エージェントスキルが読む設定か？ | triage ラベル |
| 直下 | 上のどれでもなく、プロジェクト全体を俯瞰するものか？ | この索引、ロードマップ |

ほかの文書、データ、別のリポジトリが持つ値と一覧は写さず、リンクする。

## git 管理外のディレクトリ

`docs/superpowers/` は superpowers skill が生成する設計書・実装計画の置き場で、**git 管理外**（ローカルのみ）である。
恒久的に残すべき決定は `docs/adr/` に ADR として記録すること。理由は [ADR-002](./adr/002-docs-structure.md) を参照。
