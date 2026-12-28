# 🛠️ 開発ガイド

## ローカル開発環境セットアップ

### 必要な環境

- **Node.js**: 26.x (CI/Docker)
- **TypeScript**: 6.0.3 (type-check: 7.1.2)

### 技術スタック詳細バージョン

2026-12-28時点の `package.json` の指定範囲と `package-lock.json` の固定版。`npm ci` は固定版を導入する。依存更新時はこの表も照合する。

| 技術 | 指定範囲 | 固定版 |
| --- | --- | --- |
| Next.js | `^16.4.6` | 16.5.3 |
| React | `^19.3.1` | 19.3.1 |
| TypeScript | `^6.0.3` | 6.0.3 |
| TypeScript 7 (type-check) | `npm:typescript@^7.1.2` | 7.1.2 |
| Tailwind CSS | `^4.1.17` | 4.3.5 |
| Auth.js | `^5.0.0-beta.30` | 5.0.0-beta.32 |
| Prisma | `^7.10.1` | 7.10.1 |
| ioredis | `^6.0.0` | 6.2.0 |
| Storybook | `^11.1.0` | 11.1.0 |

UIコンポーネントはshadcn/ui由来のソースとRadix UIを使う。React Queryは導入していない。ローカルPostgreSQLは `docker/docker-compose.yml` の `postgres:17-alpine` を使う。

### Storybook（見た目の確認用）

- `npm run storybook` で起動する（http://localhost:6006）。静的ビルドは `npm run build-storybook`（出力は `dist/storybook/`、git には入れない。eslint が `dist/` を見ないので、この場所にしている）。
- stories は `src/components/{ui,atoms,molecules,organisms}/` 配下で部品の隣に `*.stories.tsx` として置く（`providers/` には置かない）。設定は `.storybook/`。
- `title` は `<layer>/<PascalCase>` にそろえる（例: `ui/Button`、`molecules/ErrorNotice`）。フォルダ形式の `organisms` は代表部品を `organisms/<FolderName>`（`index.stories.tsx` または `<FolderName>.stories.tsx`）、フォルダ内サブ部品を `organisms/<FolderName>/<ComponentName>` にする（`scripts/storybook-conventions.test.ts` で自動検査）。
- ツールバーの「Theme」で `Light` / `Dark` / `Light & Dark`（並列表示）を切り替えられる（`.storybook/preview.tsx`）。`body` の直下に出る部品（ダイアログ、選択欄、メニュー）は並列表示で比べられないため、`Light` と `Dark` を1つずつ切り替えて確認する。
- ストーリーの型: `Default`（単体で props を触る）＋ `Variants` 等（状態やバリアントの一覧比較）を基本とする。小さい部品は `parameters: { layout: 'centered' }`、狭幅での折り返し確認は幅指定のラッパー（例: `w-60`）を使う。
- `*.stories.tsx` を追加・変更・削除した PR では、本文に Storybook のスクリーンショットを貼る（`scripts/check-pr.mjs` が確認。不要な場合は `スクリーンショット: 対象外（理由）`）。
- 使うのは見た目の確認だけ。テストには使わない（テストの方針は #602）。アドオンも入れていない。
- 外部へ何も送らない。telemetry は `.storybook/main.ts` と `--disable-telemetry` で、更新の確認は `--no-version-updates` で止めている。更新の確認は設定ファイルでは止められないので、`npx storybook dev` ではなく npm script で起動する。
- `next/font` の読み込みは通らないので、Storybook ではフォントが代替になる。
- devDependencies だけに入れてあり、最終の Docker イメージには入らない。

---

## プロジェクト構成

```
fishing-conditions-app/
├── docs/                          # ドキュメント（docs/README.md が索引）
│   ├── README.md
│   ├── roadmap.md
│   ├── guides/                    # 作業手順・運用
│   ├── reference/                 # 設計・仕様
│   ├── adr/                       # 技術的決定記録
│   └── perf/                      # パフォーマンス計測結果
├── k8s/                           # Kubernetesマニフェスト
├── docker/                        # Dockerfile / docker-compose.yml
├── src/                           # ソースコード
│   ├── app/                       # Next.js App Router
│   │   ├── api/                   # API Routes
│   │   ├── (auth)/                # 認証関連ページ
│   │   └── dashboard/             # ダッシュボード
│   ├── components/                # Reactコンポーネント
│   │   ├── atoms/
│   │   ├── molecules/
│   │   ├── organisms/
│   │   └── templates/
│   ├── lib/                       # ユーティリティ・設定
│   │   ├── services/              # ビジネスロジック
│   │   ├── repositories/          # データアクセス層
│   │   └── utils/                 # ヘルパー関数
│   └── types/                     # TypeScript型定義
├── public/                        # 静的ファイル
│   ├── icons/
│   └── manifest.json
├── package.json
├── vitest.config.ts               # テスト設定（テスト本体は実装の隣に置く）
├── next.config.mjs
├── tsconfig.json
└── README.md
```

---

## 開発ルール・規約

### コーディング規約

- **言語**: TypeScript strict mode
- **フォーマッター**: Biome（`npm run format`）
- **リンター**: ESLint + TypeScript ESLint
- **スタイル**: Tailwind CSS
- **コンポーネント**: shadcn/ui ベース

### ブランチ戦略

```
main                       # 本番環境
├── develop               # 開発統合ブランチ
└── <type>/<short-desc>   # 作業ブランチ
```

`<type>` はコミットの type と同じ語を使う。Issue 番号がある場合は `<type>/#<issue-no>_<desc>` としてよい。
実例: `refactor/#13` / `docs/repo-tidy` / `feat/#123_fishing-spot-pagination`

### コミット規約（gitmoji + Conventional Commits）

`commitlint.config.cts`（`extends: ['gitmoji']`）が commit-msg フックで検証する。

```
<絵文字> <type>: <説明> [#<数字>]
```

```bash
git commit -m "✨ feat: Auth.js認証機能を実装 #123"
git commit -m "📝 docs: 開発ガイドを更新"
```

- 絵文字と type の間は**半角スペース**。`✨:feat:` のようにコロンで繋ぐと落ちる
- チケット番号は `#123` のように**数字のみ**。文字列（`#TaskNo` 等）を書くと落ちる。無ければ省略する
- ヘッダー（1 行目）は 100 文字以内
- type は `commitlint.config.cts` の `type-enum` にあるもの:
  `feat` `improve` `update` `fix` `hotfix` `refactor` `delete` `style` `docs` `move` `test` `chore` `package` `WIP`

---

## 開発フロー

### 1. 機能開発の流れ

流れは、issue を選ぶ → 前提を疑う → 実装 → 実証 → レビュー → `develop` にマージ → `main` へ昇格 → 本番で確認、の順。各工程の手順は skill に書いてあり、ここには複製しない。

| 工程 | 見るもの |
|---|---|
| issue の選択から本番の確認まで | [`issue-delivery`](../../.agents/skills/issue-delivery/SKILL.md) |
| ブランチ・コミット・push・PR | [`github-push-pr`](../../.agents/skills/github-push-pr/SKILL.md)、[PR テンプレート](../../.github/pull_request_template.md) |
| テストの書き方 | [testing-policy.md](./testing-policy.md) |
| 変異テスト、テストのレビュー | [`mutation-test`](../../.agents/skills/mutation-test/SKILL.md)、[`test-review`](../../.agents/skills/test-review/SKILL.md) |
| マージしてよいかの判定 | [`merge-readiness`](../../.agents/skills/merge-readiness/SKILL.md) |
| 依存の更新 | [`updating-dependencies`](../../.agents/skills/updating-dependencies/SKILL.md) |
| ローカル起動・実 DB での確認 | [`run-app-locally`](../../.agents/skills/run-app-locally/SKILL.md) |

`develop` 向けの PR は `Refs #N` で書き、`Closes #N` は `main` 昇格 PR で付ける。`develop` と `main` は `CI Summary` が必須のチェックで、通らない PR は通常マージできない（`enforce_admins` が無効なので、管理者は飛ばせる。[ci-cd.md](./ci-cd.md)）。

### 2. 品質保証

- **自動テスト**: Vitest（選定理由は [ADR-003](../adr/003-testing-strategy.md)）
- **型チェック**: TypeScript strict mode
- **リント**: Oxlint（高速チェック）+ Biome（整形）+ ESLint（CIでの深い静的解析）
- **CI/CD**: GitHub Actions

---

## 環境変数管理

### 必要な環境変数

```bash
# データベース
# アプリ実行時の接続（本番は Neon の pooled エンドポイント）
DATABASE_URL=postgresql://...
# Prisma CLI（migrate/seed）用の接続（本番は Neon の direct エンドポイント）
# ローカルでは DATABASE_URL と同じ値でよい。未設定だと prisma:generate /
# prisma:migrate / prisma:seed / prisma:studio / prisma:reset が
# PrismaConfigEnvError で落ちる
DATABASE_URL_DIRECT=postgresql://...

# 外部API
OPENWEATHERMAP_API_KEY=...
GOOGLE_MAPS_API_KEY=...

# キャッシュ
REDIS_URL=redis://localhost:6379

# 認証
AUTH_URL=http://localhost:3000
AUTH_SECRET=...                      # npx auth secret で生成
NEXTAUTH_URL=http://localhost:3000   # 確認メールのリンクの先頭に付く

# メール（確認メールが届かないと、パスワード登録のアカウントでログインできない）
RESEND_API_KEY=...
EMAIL_FROM=...                       # 省略時は noreply@fishing-conditions.app

# Google OAuth (オプション)
AUTH_GOOGLE_ID=...                   # Google Cloud ConsoleのClient ID
AUTH_GOOGLE_SECRET=...               # Google Cloud ConsoleのClient Secret

# 監視（オプション。#283）
# 設定すると、起動時に OpenTelemetry の SDK を動かし、トレースとメトリクスを OTLP/HTTP で送る。
# 未設定なら何も送らない（ローカルとテストの既定）。本番の値は k8s/config.env
# OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
```

### 環境別設定

- **開発環境**: `.env.local`
- **Kubernetes**: `k8s/secret.enc.yaml`（SOPS/age で暗号化済み。編集は `sops k8s/secret.enc.yaml`。詳細は [k8s/README.md](../../k8s/README.md)）

---

## テスト戦略

ランナーは **Vitest**。選定理由と却下した候補は [ADR-003: テスト基盤の選定](../adr/003-testing-strategy.md) に記録している。

```bash
npm run test          # 一度だけ実行（CI と同じ）
npm run test:watch    # 変更を監視して再実行
npm run check-code    # lint + format + 型チェック + Vitest テスト
npm run test:e2e      # Playwright E2E テスト（事前に npm run e2e:up が必要）
```

変更を push する前に、必ず `npm run check-code` を実行する。

何を保証するテストを書くか（期待値の決め方、モックの使い分け、高リスク箇所の追加要件）は、[テスト品質ポリシー](./testing-policy.md)に従う。このガイドは、置き場所とコマンドだけを扱う。

### テストファイルの置き場所

**実装の隣にコロケートする。** `tests/` にまとめない。

```
src/lib/utils/dashboardUtils.ts
src/lib/utils/dashboardUtils.test.ts   ← 隣に置く
```

対応関係が一目で分かり、実装ファイルを移動したときにテストが取り残されにくいためである。

### 単体テスト（Node 環境）

外部依存を持たない純粋関数を主な対象にする（「単体テスト」「統合テスト」の用語は[テスト品質ポリシー](./testing-policy.md)の1節）。

```typescript
// src/lib/utils/dashboardUtils.test.ts（簡略化した抜粋）
import { afterEach, describe, expect, it } from 'vitest';
import { formatTime } from './dashboardUtils';

describe('表示の時刻は実行環境のタイムゾーンに依存しない', () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    process.env.TZ = originalTz;
  });

  // 2026-10-16T20:48:27Z = JST 10/17 05:48:27
  const date = new Date('2026-10-16T20:48:27Z');

  it('TZ=Asia/Tokyo', () => {
    process.env.TZ = 'Asia/Tokyo';
    expect(formatTime(date)).toBe('05:48');
  });
});
```

期待値の `05:48` は、実装の式を写したものではなく、固定の時刻を JST に直した値である。

### Route Handler・コンポーネントのテスト

ADR-003 の Stage 2 / Stage 3 にあたる。Vitest のまま、Node 環境で動かす。

- **Route Handler**（Stage 2）: `src/app/api/` の下に、Route Handler の関数を呼んで確かめるテストがある（例: `src/app/api/scores/route.test.ts`）。外部への依存はモックやスタブに置き換える（分類は[テスト品質ポリシー](./testing-policy.md)の5節）。
- **コンポーネント**（Stage 3）: `.test.tsx` の多くは `renderToStaticMarkup`（`react-dom/server`）で描画した HTML を確かめる。jsdom と React Testing Library は導入していない。ブラウザ上の操作は E2E（Playwright、下の節）で確かめる。

### E2E テスト（Playwright）

ブラウザを通した画面の一連の流れは、Vitest とは別ランナーの Playwright Test で検証する（[ADR-003](../adr/003-testing-strategy.md)）。テスト本体はリポジトリ直下の `e2e/*.spec.ts` に置き、`npm run check-code`（`npm run test`）には含めない。起動・外部 API スタブ・シナリオ一覧は [E2E 環境](./e2e-env.md)。

---

## デバッグ・トラブルシューティング

### よくある問題と解決方法

#### 1. 外部API接続エラー

```bash
# APIキーが設定されているかだけを確かめる（値は出さない）
grep -c '^OPENWEATHERMAP_API_KEY=' .env.local

# ネットワーク接続テスト
curl "https://api.openweathermap.org/data/2.5/weather?q=Tokyo&appid=YOUR_API_KEY"
```

#### 2. データベース接続エラー

```bash
# PostgreSQL接続確認 (docker-compose)
docker compose -f docker/docker-compose.yml exec postgres pg_isready

# ローカルDB起動
cd docker && docker compose up -d postgres

# Prisma Studio でDB確認
npm run prisma:studio
```

#### 3. キャッシュ関連の問題

```bash
# Redis接続確認
redis-cli ping

# キャッシュクリア
# 次はローカルの Redis の全キーを消す。消してよいことを確かめてから実行する
redis-cli flushall
```

### ログ確認

```typescript
// 開発環境でのデバッグログ
console.log('Weather API Response:', weatherData);

// 本番環境での構造化ログ
logger.info('User login successful', { userId, timestamp });
```

---

## パフォーマンス最適化

### フロントエンド最適化

- **画像最適化**: Next.js Image コンポーネント使用
- **コード分割**: 動的インポートでバンドルサイズ削減
- **キャッシュ活用**: 用途に応じたデータキャッシュ (Redisなど)
- **Core Web Vitals**: LCP、FID、CLS の監視・改善

### バックエンド最適化

- **データベースクエリ**: インデックス最適化
- **API レスポンス**: gzip圧縮、並列処理
- **キャッシュ戦略**: Redis による多層キャッシュ
- **外部API**: レート制限・リトライ機能

---

## セキュリティ対策

### 開発時の注意点

- **APIキー**: 環境変数で管理、コードにハードコーディング禁止
- **入力検証**: Zod による型安全な検証
- **認証**: NextAuth.js による適切な認証実装
- **CORS**: 適切なオリジン設定

### セキュリティチェックリスト

- [ ] 環境変数の適切な管理
- [ ] 入力値の検証・サニタイズ
- [ ] 認証・認可の実装
- [ ] HTTPS の強制
- [ ] セキュリティヘッダーの設定

---

## デプロイメント

### 現状

本番向けの構成は Raspberry Pi 5 上の k3s (Cloudflare Tunnel + Traefik)。稼働状態はデプロイ履歴とヘルスチェックで確認する。

- **ローカル**: docker compose に一本化（k8s のローカル環境は用意していない）
- **本番相当**: Raspberry Pi 5 + k3s（arm64）。マニフェストは [k8s/README.md](../../k8s/README.md)
- **ステージング環境**: 未構築。今後整備する

### CI/CD の現状

GitHub Actions で lint / format / type-check / test / build、KubernetesマニフェストとDockerイメージを検証している（詳細は [ci-cd.md](./ci-cd.md)）。
`.github/workflows/deploy.yml` は `main` へのpush（`main` の手動実行も可）で arm64 イメージをビルドして GHCR へ push し、cosign で署名する。本番への反映は fishing-infra の Flux へ移行中（この workflow は k3s に触れない）。developへのマージでは動かない。

---

## 参考リンク

### 技術ドキュメント

- [Next.js Documentation](https://nextjs.org/docs)
- [React Documentation](https://react.dev/)
- [TypeScript Handbook](https://www.typescriptlang.org/docs/)
- [Tailwind CSS](https://tailwindcss.com/docs)
- [shadcn/ui](https://ui.shadcn.com/)

### 外部API

- [OpenWeatherMap API](https://openweathermap.org/api)
- [WorldTides API](https://www.worldtides.info/apidocs)
- [Google Maps API](https://developers.google.com/maps)

### インフラ・ツール

- [PostgreSQL Documentation](https://www.postgresql.org/docs/)
- [Prisma Documentation](https://www.prisma.io/docs/)

