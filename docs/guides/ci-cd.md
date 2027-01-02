# CI/CD Documentation

## 📋 概要

このプロジェクトでは、GitHub Actionsを使用したCI/CDパイプラインを構築しています。コード品質の自動チェック、ビルド検証を実施し、高品質なコードベースを維持します。

> **照合の範囲**: 2026-11-20 に現状と照合したのは、CI のジョブ構成、トリガー、ブランチ保護、Phase 2 と Phase 4 の状態、ローカルでの実行の節。**「ESLint設定の最適化」「Huskyによる自動整形」「CI失敗時の対処法」「Phase 3」「Phase 5」の各節は未照合**（Phase 5 の依存更新だけは Renovate に合わせた）。

## 🔄 CI/CDフロー

```
PR作成/push → GitHub Actions CI起動
  ├─ Code Quality Check
  │   ├─ ESLint
  │   ├─ Biome Format Check
  │   ├─ TypeScript Type Check
  │   ├─ Fishing-api の仕様と生成した型の確認（Check Fishing-api spec and generated types）
  │   ├─ Vitest（ユニットテスト）
  │   ├─ actionlint（ワークフローの検査）
  │   └─ 仕様（正）文書の確認（develop 向けの pull_request 時のみ）
  │
  ├─ Build Verification（Quality Check 通過後）
  │   ├─ Prisma Client生成
  │   ├─ 生成した Prisma Client がコミット済みかの確認
  │   └─ Next.js Production Build
  │
  ├─ Kubernetes Manifests（Quality Check とは独立に並列実行）
  │   ├─ kustomize build
  │   ├─ kubeconform -strict（k8s 1.34 スキーマ）
  │   ├─ Secret が描画されていないことの確認
  │   ├─ secret.enc.yaml が暗号化されていることの確認
  │   └─ ベースとのレンダリング差分をジョブサマリに出す（PR のみ）
  │
  ├─ Docker Images（migrator と runner のイメージをビルド。Quality Check とは独立に並列実行）
  │
  ├─ E2E Environment（PostgreSQL・Redis の service container + 上流スタブでスモークと Playwright E2E を実行）
  │
  ├─ Repository Rules（Python の単体テスト、リンク、triage ラベル、commitlint、PR の検査）
  │
  └─ CI Summary（上の6ジョブを集約。ブランチ保護の必須チェック。E2E Environment は main 向け PR のみ合否に含める）
```

## 🚀 実装済みCI

### 1. メインCI ([.github/workflows/ci.yml](../../.github/workflows/ci.yml))

**トリガー条件:**
- `main`, `develop` ブランチへの `push`
- すべての `pull_request`（PR を積み重ねても走らせるため、base ブランチを限定しない）

**実行環境:**
- OS: `ubuntu-26.04`（`ubuntu-latest` にはしない。Docker Images ジョブは `ubuntu-26.04-arm`）
- Node.js: `26.x`
- タイムアウト: Quality Check 10分 / Build 15分 / Manifests 5分 / Docker Images 30分 / E2E Environment 15分 / Repository Rules 10分

#### ジョブ1: Code Quality Check

コード品質を担保するためのチェックを、1つのジョブ内で順に実行します。

| チェック項目 | コマンド | 目的 |
|------------|---------|------|
| **ESLint** | `npm run lint` | コーディング規約違反、潜在的バグの検出 |
| **Biome** | `npm run format:check` | コードフォーマットの統一性確認 |
| **TypeScript** | `npm run type-check` | 型安全性の検証 |
| **Fishing-api の仕様と型** | `npm run openapi:check`（step 名は `Check Fishing-api spec and generated types`。失敗したら5秒おいて3回まで試す） | `openapi/fishing-api.lock` の固定コミットから仕様を取り直し、コミット済みの `openapi/` と `src/lib/api/fishing-api.gen.ts` に差が出ないことの確認（#495） |
| **Vitest** | `npm run test` | ユニットテストの実行 |
| **actionlint** | （ワークフローの検査） | `.github/workflows/` の構文・式の誤りの検出 |
| **仕様（正）文書の確認** | `node scripts/check-spec-docs.mjs`（`pull_request` 時のみ。`main` 向けの昇格 PR では飛ばす） | 仕様（正）文書の「対応する実装」を変えた PR で文書の確認漏れを検出 |

##### 仕様（正）文書の確認（develop 向けの `pull_request` 時のみ）

`docs/reference/*.md` のうち冒頭が `**状態**: 仕様（正）` の文書について、その「対応する実装」にあるファイルを変えた PR で文書の見直しを求めるチェック（#509、[ADR-010](../adr/010-spec-source-of-truth.md)）。

- **昇格 PR では飛ばす**: `main` 向けの PR（develop → main の昇格）では、このステップを実行しない（`github.base_ref != 'main'`）。昇格 PR の差分には複数の PR の実装がまとまって入り、確認行が無くて落ちる（昇格 #497 で再現）。develop 向けの各 PR で確認済みのため。
- **対象**: PR の変更ファイルのうち、テストファイル（`*.test.*`、`*.spec.*`、`__tests__/`、`e2e/`）を除いたファイル。文書側のディレクトリ指定（末尾 `/`）は前方一致、ファイル指定は完全一致で突き合わせる。
- **通過条件**: 該当する仕様（正）文書ごとに、次のいずれかを満たすこと。複数文書に当たる場合は、それぞれの文書で満たす必要がある。
  1. 同じ PR で `docs/reference/<文書名>` を更新している
  2. 仕様に変更がない場合、PR 本文に次の形式で1行書く（理由は空不可、全角・半角括弧のどちらも可）:
     ```text
     仕様の確認: <文書名>: 変更なし（理由）
     ```
     本文を直したら、空のコミットを push するか、PR を閉じて開き直す。`pull_request` の既定の types に `edited` が無く、本文を編集しても CI は再実行されない（Re-run しても、イベントの内容は元の本文のまま）。
- **セキュリティ**: PR 本文はワークフローの `env:`（`PR_BODY`）で渡し、`run:` に `${{ }}` で直接埋め込まない。

**注意点:**
- フォーマットチェックは **チェックのみ** で自動修正はしません
- ローカルでの修正を推奨: `npm run lint-and-format`
- Huskyによりコミット時に自動整形されます

##### Prisma の migration の凍結

`prisma/migrations/` に新しいフォルダやファイルを足すと、Vitest の `scripts/prisma-migrations.test.ts` が落ちます（[#538](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/538)）。スキーマの変更は Fishing-api の goose で行います。

#### ジョブ2: Build Verification

本番環境向けビルドが成功することを確認します。

```yaml
steps:
  1. .env.example を .env にコピー（DATABASE_URL などはダミー値）
  2. Prisma Client生成（npx prisma generate）
  3. Next.js Production Build（npm run build）
```

**このジョブの意義:**
- デプロイ前にビルドエラーを検出
- Prisma Clientの生成が正しく動作することを確認
- 依存関係の問題を早期発見

#### ジョブ3: Kubernetes Manifests

`k8s/` のマニフェストをクラスタ無しで静的検証します。`k8s/overlays/local` を廃止して
PR 時点の検証手段が減ったため追加しました。npm 依存を使わないので Quality Check には
従属させず、並列で走らせています。

```yaml
steps:
  1. kustomize / kubeconform をバージョン固定で取得
     - master / latest 参照だと上流の更新だけでCIが赤にも緑にも変わる
  2. kustomize build k8s/ → kubeconform -strict -kubernetes-version 1.34.0
     - 本番の k3s v1.34.6+k3s1 に合わせる
  3. 描画結果に kind: Secret が無いことを確認
     - kustomize は SOPS を復号できない。混入すると暗号文のまま
       Secret を上書きして全Podが起動不能になる
  4. secret.enc.yaml が実際に暗号化されていることを確認
     - .gitignore が守るのは secret.yaml という名前だけなので、
       secret.enc.yaml に平文が入る事故はここでしか止められない
```

#### ジョブ4: Docker Images

`ubuntu-26.04-arm` で migrator と runner の2つのイメージをビルドし、Dockerfile の退行を PR の時点で検出します（push はしません）。Quality Check には従属させず、並列で走ります。

#### ジョブ5: E2E Environment

Postgres・Redis を service container で用意し、`npm run e2e:up` で E2E 用の環境を立てて `npm run e2e:smoke` と `npm run test:e2e`（Playwright / Chromium）を流す。`main` 向け PR のときだけ、続けてダミーの Maps のキーで `e2e:up` し直し、Maps の初期化に失敗したときの E2E（#451）を流す（ビルドが1回増えるため）。失敗時は `e2e:down` で `.e2e/` を消す前に `.e2e/app.log`・`.e2e/stub.log` の末尾をログに出し、`playwright-report/` と `test-results/` を 7 日間 artifact として残す。`services:` はジョブをまたいで共有できないので、実 DB のテスト（#354）は、このジョブにステップを足すか、同じ定義を写して使う。詳細は [e2e-env.md](./e2e-env.md)。

#### Repository Rules

Python の単体テスト（hook・mutate.py・deps.py）、Markdown のリンク切れ、triage ラベルの実在を確かめる。PR では加えて、コミットメッセージとタイトルの commitlint（同じリポジトリの `develop` から `main` への昇格 PR を除く）と、`scripts/check-pr.mjs`（main 向けは同じリポジトリの `develop` からだけ、issue の閉じ方、コードを変えたときの[本文の3つの欄](./testing-policy.md#10-pr-本文の3つの欄)、テストや高リスク箇所を変えたときの本文の掲載、`*.stories.tsx` を変えたときのスクリーンショット掲載）を流す。PR 本文だけを直しても走り直さないので、空のコミットを push するか PR を閉じて開き直す（Re-run は、イベントの内容が元の本文のまま）。

Build Verification は `src/generated` が生成し直されていることを、Kubernetes Manifests はベースとのレンダリング差分をジョブサマリに出すことも行う。

#### ジョブ6: CI Summary

Code Quality Check、Build、Manifests、Docker Images、Repository Rules、E2E Environment の結果を集約し、GitHub Actions Summaryに表示します。E2E Environment 以外のいずれかが失敗すると失敗します。E2E Environment は `main` 向け PR（`github.event_name == 'pull_request' && github.base_ref == 'main'`）のときだけ合否に含め、`develop` 向け PR や `push` では参考結果として表示のみ行います。

```
✅ 成功時: "🟢 All checks passed!"
🟢 E2E だけ失敗（必須でないとき）: "🟢 Required checks passed! (E2E Environment: failure)"
❌ 失敗時: 各ジョブの結果を個別表示
```

#### main 向けだけのステップを確かめる方法

`main` 向けの PR でだけ動くステップは、develop 向けの PR で条件を一時的に `if: true` にした WIP の commit を push すると確かめられます。この方法で確かめられるのは、Code Quality Check に従属しないジョブ（いまは E2E Environment）のステップに限ります。

- actionlint が定数の条件を指摘して落ちます。その run の Code Quality Check の失敗は想定どおりです（後続の Build Verification は飛び、CI Summary も失敗します）。
- 条件を戻す commit を、同じ PR に入れます。
- PR 本文に、確かめた run の URL を書きます。

### 変異テストの報告 ([.github/workflows/mutation-report.yml](../../.github/workflows/mutation-report.yml))

すべての `pull_request` で、変更した `src/**/*.{ts,tsx}`（テスト・stories・`src/generated/` を除く）に StrykerJS を流し、結果を Job Summary に出す（#667）。**CI は止めない**（点数の下限を置かず、`CI Summary` の集約にも含めない）。

- 生き残った変異は、テストを足すか、残す理由を PR 本文に書く
- 道具が失敗したとき（起動や試走の失敗、11分の時間切れ）は、`::warning::` と Summary の見出し「変異テストは実行できませんでした」「変異テストは時間内に終わりませんでした」で分かる
- 手元では `npm run test:mutate -- <実装ファイル...>`。CI と同じ `scripts/stryker-mutate.mjs` を通る

### 2. ブランチ保護

`develop` と `main` のどちらも、**`CI Summary` を必須のステータスチェック**にしています（`strict: false`）。CI が落ちた PR は通常マージできません（`enforce_admins` が無効なので、管理者は飛ばせます）。レビュー承認も必須にしていません。

### 3. Concurrency制御

同じPRで複数のpushがあった場合、古いワークフローを自動キャンセルします。

```yaml
concurrency:
  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true
```

**メリット:**
- CI実行時間の短縮
- GitHub Actions使用時間の節約
- 最新のコミットのみをチェック

## 🔧 ESLint設定の最適化

### 問題点と解決策

**以前の問題:**
TypeScriptルール(`@typescript-eslint/*`)が全ファイル(`.js`含む)に適用され、CIで意図しないエラーが発生していました。

**解決方法:**
[eslint.config.mts](../../eslint.config.mts) を修正し、**ファイルタイプごとにルールを分離**しました。

```typescript
// TypeScriptルールはTSファイルのみに適用
{
  files: ['**/*.{ts,mts,cts,tsx}'],
  ...tseslint.configs.recommended
}

// JavaScriptファイルには基本ルールのみ
{
  files: ['**/*.{js,mjs,cjs}'],
  rules: js.configs.recommended.rules
}
```

### 設定ファイルの扱い

| ファイル | 形式 | sourceType |
|---------|------|-----------|
| `postcss.config.js` | ESM | `module` |
| `next.config.mjs` | ESM | `module` |

## 📊 ローカルでの実行

### コミット前の推奨チェック

```bash
# 全チェックを一括実行（CI の Quality Check と Build 相当）
npm run lint && npm run format:check && npm run type-check && npm run test && npm run build

# 最小限
npm run type-check && npm run lint && npm run build
```

### 自動修正

```bash
# lint + format を自動修正
npm run lint-and-format

# 個別実行
npm run lint:fix
npm run format
```

### Huskyによる自動整形

このプロジェクトでは**Husky + lint-staged**が設定されており、`git commit`時に自動で以下が実行されます:

1. `src/**/*.{js,jsx,ts,tsx}`: Oxlint によるチェック → Biome による自動修正（`biome check --write`）
2. `src/**/*.{json,md}`: Biome による自動整形（`biome format --write`）

そのため、**手動でformatコマンドを実行する必要はほとんどありません**。

## 🚫 CI失敗時の対処法

### 1. ESLintエラー

```bash
# エラー詳細を確認
npm run lint

# 自動修正可能なものを修正
npm run lint:fix

# 手動修正が必要な場合はエラーメッセージに従う
```

### 2. フォーマットエラー

```bash
# フォーマット適用
npm run format

# または再コミット（Huskyが自動整形）
git add <直したファイル>
git commit --amend --no-edit
```

### 3. 型エラー

```bash
# 型エラー詳細を確認
npm run type-check

# tsconfig.jsonまたはコードを修正
```

### 4. ビルドエラー

```bash
# ローカルでビルドを実行
npm run build

# Prisma Clientを再生成（必要に応じて）
npm run prisma:generate
```

## 🔮 今後の拡張予定

### Phase 2: テスト自動化
- [x] Vitestセットアップ
- [x] ユニットテスト実行CI追加（Code Quality Check の中で実行）
- ~~コードカバレッジ計測~~（不採用。[testing-policy.md](./testing-policy.md) の8節）
- [x] E2Eテスト（Playwright。`e2e-env` ジョブで実行。#439。Maps の初期化の失敗は `main` 向け PR だけ。#451）
- [ ] 実 DB（PostgreSQL・Redis）を使うテスト（service container は `e2e-env` ジョブにある。テストの切り替えは #354）

### Phase 3: Prismaマイグレーション検証
- [ ] `prisma-check.yml` ワークフロー作成
- [ ] PostgreSQLサービスコンテナ起動
- [ ] `prisma migrate deploy` 検証
- [ ] PRで `prisma/schema.prisma` 変更時に自動実行

### Phase 4: 自動デプロイ
- [x] イメージのビルドとレジストリへの push（arm64）
- [x] main 統合時のビルドと署名（[deploy.yml](../../.github/workflows/deploy.yml)）。cosign のキーレス署名を `fishing-app` と `fishing-app-migrator` の digest に付ける
- [x] 本番への反映は fishing-infra の Flux（設計は fishing-infra#12）。この repo の workflow は k3s に触れない
- ~~k3s への自動デプロイ（deploy ジョブ）~~（#555 で止めた。戻すときは git の履歴から）
- [ ] Slack通知連携

### Phase 5: PR自動化
- [ ] PRラベル自動付与（変更ファイルパスベース）
- [ ] コミットメッセージ検証（commitlint）
- [x] 依存関係自動更新（Dependabot ではなく Renovate。[renovate.md](./renovate.md)）

## 🔐 Secrets/Variables管理

CI（`ci.yml`）は Secrets を使いません。`deploy.yml` が使うのは `NEXT_PUBLIC_*` のビルド引数と `GITHUB_TOKEN`、署名用の OIDC トークン（`id-token: write`）です。`production` 環境の Secret は、戻すときのために残してあります。値はこの文書に書きません。

## 📚 参考リソース

- [GitHub Actions公式ドキュメント](https://docs.github.com/ja/actions)
- [Next.js CI/CD ベストプラクティス](https://nextjs.org/docs/pages/building-your-application/deploying/ci-build-caching)
- [ESLint Flat Config](https://eslint.org/docs/latest/use/configure/configuration-files)
- [Biome CI統合](https://biomejs.dev/recipes/continuous-integration/)

## 🎯 チェックリスト

CI構築完了の確認:

- [x] `.github/workflows/ci.yml` 作成
- [x] ESLint設定最適化（ファイルタイプ別）
- [x] ローカルで全チェック成功
- [x] CI/CDドキュメント作成
- [x] PRでCIが正常動作することを確認
- [x] mainマージ前にCIが必須チェックとなることを設定（`develop` と `main` に `CI Summary`）

---

**Last Updated**: 2026-11-28
**Maintained by**: @kazumadev619-dev
