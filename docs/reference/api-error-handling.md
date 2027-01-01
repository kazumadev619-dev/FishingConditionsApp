# API エラーハンドリング - 使用方法ガイド

> - **状態**: 仕様（正）
> - **対応する実装**: `src/lib/api/`、`src/lib/apiErrorUtils.ts`、`src/lib/prisma.ts`、`src/auth/callbacks/signInCallback.ts`、`src/auth/callbacks/jwtCallback.ts`、`src/auth/providers/credentials.ts`、`src/auth/utils/userRepository.ts`、`src/lib/actions.ts`、`src/lib/email.ts`、`src/lib/token.ts`、`src/app/auth/verification-error/page.tsx`、`src/app/dashboard/resolveLocation.ts`、`src/lib/locationIdentity.ts`、`src/lib/portMappingService.ts`、`src/lib/openWeatherService.ts`、`src/lib/tideService.ts`、`src/lib/googleMapsClient.ts`、`src/lib/rateLimit.ts`、`src/lib/cache/client.ts`、`src/lib/clientErrors.ts`、`src/lib/requestBody.ts`、`src/lib/validators/`、`src/app/api/`、`src/app/readyz/route.ts`、`src/app/error.tsx`、`src/app/global-error.tsx`、`src/app/ServerErrorScreen.tsx`、`src/app/dashboard/error.tsx`、`src/app/dashboard/page.tsx`、`src/app/dashboard/UnavailableCard.tsx`、`src/instrumentation-client.ts`、`src/components/molecules/FishingLocationMap.tsx`、`src/hooks/useLocationSearch.ts`、`next.config.mjs`（`proxyClientMaxBodySize`）
> - **最終確認**: 2027-01-01（#583 で、`/dashboard` の場所の指定の読み方と、回数の確認で起きた例外の行き先を足した）。2026-12-30（#583 で、想定外の例外を受ける3つの画面を足し、`/dashboard` のページ全体の失敗を失敗のステータスに合わせた）。2026-12-29（中継の失敗の応答を ADR-014 に合わせ、Go への中継の節と、決まりと今の実装の違いの表を直した。src/lib/api/fishingApiRelay.ts と突き合わせた）。2026-12-28（[ADR-014](../adr/014-error-response-contract.md) に合わせて、「エラーの分類と扱い」の表と、Go への中継の節を直した。決まりと今の実装が違うところは、「Go に置き換えたあと」と「今の実装」に分けて書き、「今の実装」は develop（d49a4ba）のコードで確かめた）。2026-12-24（天気の呼び出し回数の上限に届いたときの扱いと、Geocoding の `OVER_DAILY_LIMIT` の分類、`RATE_LIMITED` の画面の文言を足した。`/api/conditions/tide` と `/api/scores` が受け付ける入力の形の節を足した）。2026-12-22（`POST /api/favorites`、`POST /api/auth/verify-email`、Auth.js の `POST /api/auth/*` の本文の大きさの上限と、proxy が読む本文の大きさの上限を足した）。2026-12-06（#536 で、Fishing-api（Go）への中継の節を足した。#551 で、上流が 200 で壊れた JSON を返したときの扱いを足した。#546 で、DB の接続とクエリのタイムアウト、`Query read timeout` と時間切れの `P2028` の判定を足した）。2026-12-05（#482 の3で、Google ログインと旧トークンの DB 障害の扱いを、一覧の 2・7〜9 と判定の対象に反映した。#482 の3で、`/dashboard` の地点の解決の DB 障害の扱いを、一覧の 10 に反映した。同じく #482 の3で、新規登録の DB 障害のログを、一覧の 5 に反映した。#482 の3で、メール確認の DB 障害の扱いを、一覧の 4 に反映した。#482 の3で、パスワードのログインの DB 障害の扱いを、一覧の 6 に反映した。同じく #482 の3で、`logDatabaseError` の切り出しと、「DB を使う入口」の一覧を足した。#482 で、自動リトライの範囲と `retryable` の意味、`/dashboard` の上流の障害の受け方を直した。#474 で、DB 障害のログの `code` と、判定の対象にしない経路を足した。#479 で、tide736 に無い港コードの扱いを足した。#488 で、`/dashboard` も同じ規則で取得することを足した）。2026-11-28（#476 で、回数制限の `warn` に載せる項目を足した。#472 で、回数制限で利用者 ID をどう確かめるかを足した）。2026-11-27（#473 で、`CLIENT_ERROR` の利用者向け文言を「一時的に利用できません。時間をおいて再度お試しください。」へ統一し、`/api/scores` の API キー未設定時 503 チェック、`/api/locations/search` の 503 の文言と `code`（`API_NOT_CONFIGURED`）を `/api/weather` に統一、`tide736` の非オブジェクト応答の 502 分類を反映）。2026-11-23（`/api/scores` が天気と潮汐を並べて呼ぶこと、両方が失敗したときの扱いを、実装に合わせて足した。仕様と実装の突き合わせで、使用例の文言、`DB_ERROR` のログの形、対応する実装を直した。#428 で、上流を呼び出す API ルートと `tideService` の `ApiError` 分類、DB 障害の 503 分類、`/readyz` の `error` ログを反映）。2026-11-22（`error-classification.md` の分類の決まりをこの文書に統合し、画面の例外の受け口の約束をこの文書に書いた。#446）。2026-11-21（#379 で、使われていない `timeout`・`retries`・`isRetryable` の記述を消した。2026-11-21 に 4xx の種別とリトライの範囲を #389 で直した。#414 で、上流の応答が不正なときの節を足した。2026-11-07 に 429 を #368 で直した。リトライの条件・ログ・`apiErrorUtils.ts` は #388 で実装と突き合わせて直した）

## 概要

エラーを3つに分けた扱い（HTTP ステータス、ログのレベル、リトライ、通知）は、この文書の「エラーの分類と扱い」にある。

**この文書は2つの時点を書く。** API を Go（Fishing-api）に置き換えたあとの決まりは [ADR-014](../adr/014-error-response-contract.md) で、ほかの節の多くは今の Next の実装（`src/`）の説明である。両方が出る所では、「Go に置き換えたあとの決まり」と「今の実装」を見出しか行頭で分けて書く。今の実装が決まりと違う所は、「エラーの分類と扱い」の「決まりと今の実装の違い」にまとめた。

Go に置き換えるまで、今の Next のテストの期待値は「今の実装」から取る。中継（Go への呼び出し）は ADR-014 に合わせたので、そのテストの期待値は「Fishing-api（Go）への中継」の節から取る。

`src/lib/api/` に実装したエラーハンドリング機構の使用方法を説明します。クライアントは `@/lib/api/client`、`ApiError` と `ApiErrorType` は `@/lib/api/types` から import します。

**この HTTP クライアントはサーバー専用です。** `openWeatherMapClient` と `googleMapsClient` のキーはサーバー専用で、`NEXT_PUBLIC_` を付けられません（#143）。`'use client'` のコンポーネントから呼ばず、Route Handler・Server Action・サーバーコンポーネントから使います。ブラウザには `/api/*` の応答だけを返します。

## エクスポートされた型とクラス

### 1. ApiErrorType (列挙型)

```typescript
export enum ApiErrorType {
  TIMEOUT = 'TIMEOUT',               // リクエストタイムアウト
  RATE_LIMITED = 'RATE_LIMITED',     // API レート制限（429）
  SERVER_ERROR = 'SERVER_ERROR',     // サーバーエラー（5xx）
  CLIENT_ERROR = 'CLIENT_ERROR',     // クライアントエラー（4xx）
  NETWORK_ERROR = 'NETWORK_ERROR',   // ネットワークエラー
}
```

### 2. ApiError (カスタムエラークラス)

```typescript
export class ApiError extends Error {
  constructor(
    message: string,
    public type: ApiErrorType,
    public statusCode?: number,
    public retryable: boolean = false,
  )
}
```

**プロパティ:**
- `message`: エラーメッセージ
- `type`: エラーの種類（ApiErrorType）
- `statusCode`: HTTP ステータスコード（該当する場合）
- `retryable`: 時間をおいて再試行すれば成功しうるかを示す印。自動でリトライするかどうかではない（自動リトライの範囲は下の[「自動リトライの範囲」](#自動リトライの範囲)）

## 使用例

### 基本的なエラーハンドリング

```typescript
import { openWeatherMapClient } from '@/lib/api/client';
import { ApiError, ApiErrorType } from '@/lib/api/types';
import { getErrorMessage } from '@/lib/apiErrorUtils';

try {
  const weather = await openWeatherMapClient.get('/weather', {
    params: {
      lat: '35.6762',
      lon: '139.6503',
    },
  });

  console.log('天気データを取得しました:', weather);
} catch (error) {
  if (error instanceof ApiError) {
    // ログは種別ごとに分ける
    switch (error.type) {
      case ApiErrorType.TIMEOUT:
        console.error('リクエストがタイムアウトしました');
        break;

      case ApiErrorType.RATE_LIMITED:
        console.error('API のレート制限に達しました');
        break;

      default:
        console.error(`API エラー: ${error.type} (${error.statusCode})`);
    }

    // 利用者に出す文言は、種別によらず getErrorMessage を使う
    const userMessage = getErrorMessage(error); // 画面に表示する
  } else {
    // ApiError 以外の予期しないエラー
    console.error('予期しないエラー:', error);
  }
}
```

### タイムアウトとリトライの設定

以降の「リトライ」の節は、今の Next の `ApiClient` の実装の説明である。Go に置き換えたあとのやり直しは、ADR-014 の5節に従う。どの失敗をやり直すかは、ADR-014 の4節の表の「自動でやり直す」列を見る（[決まりと今の実装の違い](#決まりと今の実装の違い)）。

今の実装は、タイムアウトは 10 秒、リトライは最大 3 回（最初の呼び出しと合わせて 4 回）で固定です。呼び出しごとには変えられません（#379 で、使っている呼び出しが無かった `timeout`・`retries` を削った）。遅延は 100ms・200ms・400ms です（`src/lib/api/retryStrategy.ts`）。

API キーが必要なクライアントで、キーが未設定のときは、上流を呼ばず、`ApiErrorType.CLIENT_ERROR`（`retryable: false`）を投げます（`src/lib/api/client.ts`）。

### リトライ可能なエラーの判定

```typescript
try {
  const data = await openWeatherMapClient.get('/weather', { /* ... */ });
} catch (error) {
  if (error instanceof ApiError && error.retryable) {
    console.log('このエラーはリトライ可能です');
    console.log(`状態: ${error.type}, ステータス: ${error.statusCode}`);

    // 手動でリトライする場合
    // await retryWithExponentialBackoff(() => openWeatherMapClient.get(...));
  }
}
```

### Server Action での使用

```typescript
'use server';

import { openWeatherMapClient } from '@/lib/api/client';
import { ApiError } from '@/lib/api/types';
import { getErrorMessage, logApiError } from '@/lib/apiErrorUtils';
import { logger } from '@/lib/logger';

export async function fetchWeatherData(lat: number, lon: number) {
  try {
    const weather = await openWeatherMapClient.get('/weather', {
      params: {
        lat: String(lat),
        lon: String(lon),
      },
    });

    return { success: true, data: weather };
  } catch (error) {
    if (error instanceof ApiError) {
      // 構造化ログに記録する（`src/lib/apiErrorUtils.ts`。詳細は後述）
      logApiError(error, { operation: 'fetchWeatherData' });

      // 利用者向けの文言は自分で書かず、getErrorMessage を使う
      const userMessage = getErrorMessage(error);

      return {
        success: false,
        error: userMessage,
        retryable: error.retryable,
      };
    }

    // ApiError 以外のエラー
    logger.error({ error }, 'Unexpected error');
    return {
      success: false,
      error: '予期しないエラーが発生しました。',
      retryable: false,
    };
  }
}
```

## リトライロジックの詳細

### 指数バックオフ

リトライ時の待機時間は指数バックオフで自動的に計算されます：

- **1回目のリトライ**: 100ms 待機
- **2回目のリトライ**: 200ms 待機
- **3回目のリトライ**: 400ms 待機
- **最大**: 5秒（それ以上は 5秒で固定）

```
attempt:     0     1     2
delay:      100ms 200ms 400ms
            └─┬──┘└─┬──┘└─┬──┘
            fetch  wait  fetch  wait  fetch
```

### リトライ対象エラー

自動的にリトライされるエラー：

```typescript
const RETRYABLE_STATUS_CODES = [
  408,  // Request Timeout
  500,  // Internal Server Error
  502,  // Bad Gateway
  503,  // Service Unavailable
  504,  // Gateway Timeout
];
```

タイムアウトもリトライ対象です。ネットワークエラーは、`TypeError` で、メッセージに `fetch` を含むものだけがリトライ対象です（`src/lib/api/client.ts`）。それ以外の `TypeError` は `NETWORK_ERROR` になりますが、リトライしません。

**429（レート制限）はリトライしません。** 上流が絞っているときに叩き直すと、呼び出しが増えるだけで、状況を悪くするためです（#317）。429 は `ApiErrorType.RATE_LIMITED`、`retryable: false` になります（`src/lib/api/errorHandler.ts`）。

### リトライしないエラー

上の一覧にないステータスコードは、自動リトライされません。501・505 などの 5xx も同じです。

- 4xx は `ApiErrorType.CLIENT_ERROR`（400・401・403・404・405・409・422 など）。クライアント側の問題（不正なリクエスト、認証エラーなど）なので、リトライしても成功しません（408 を除く）。
- 5xx は `ApiErrorType.SERVER_ERROR`。一覧（500・502・503・504）以外はリトライしません。
- 408 は 4xx なので `CLIENT_ERROR` ですが、一覧にあるのでリトライします。

種別（`type`）は、429 を除いてステータスコードで決まります。500 未満は `CLIENT_ERROR`、500 以上は `SERVER_ERROR` です。HTTP の応答では、自動リトライするかどうかも `retryable` の値も、種別ではなく一覧で決まります（`src/lib/api/errorHandler.ts`）。

### 自動リトライの範囲

自動リトライは、HTTP の層の失敗（応答が !ok、タイムアウト、`fetch` の `TypeError`）だけで行います（`src/lib/api/client.ts`）。HTTP は成功して、本文が壊れた JSON だったものと、本文の検証で弾いたもの（天気・潮汐・Geocoding の3か所の 502）は、`retryable: true` でも自動リトライしません。`retryable` は、時間をおいて再試行すれば成功しうるかを示す印です。

## デバッグ方法

### ログの確認

リトライするたびに、サーバーで pino の構造化ログ（warn）が出ます（`src/lib/api/client.ts`）。

| 契機 | メッセージ | 項目 |
|---|---|---|
| リトライ対象のステータス（上の一覧）の応答 | `Retrying API request` | `endpoint`、`attempt`、`maxRetries`、`delayMs` |
| タイムアウト | `Retrying API request after timeout` | 上と同じ + `reason: 'timeout'` |
| ネットワークエラー | `Retrying API request after network error` | 上と同じ + `reason: 'network_error'` |

呼び出しはサーバーで行うので、リトライはブラウザの DevTools には見えません。サーバーのログで確認します。ログに自動で付く `trace_id`・`span_id` や、外部 API 呼び出しの所要時間・エラー種別メトリクス（`fishing.upstream.request.duration`）の仕様は [observability.md](./observability.md) を参照してください。

## エラー表示とログのヘルパー（`src/lib/apiErrorUtils.ts`）

- `getErrorMessage(error: ApiError): string`: `ApiErrorType` から、利用者向けの日本語のメッセージを返す。
- `logApiError(error: ApiError, context?)`: `{ ...context, type: 'API_ERROR', errorType, statusCode, message, retryable, timestamp }` を、メッセージ `API request failed` で `logger.error` に出す。`type`・`errorType`・`statusCode`・`message`・`retryable`・`timestamp` は context で上書きできない（固定フィールドが後に来る）。
- `createApiErrorResponse(error: ApiError, context?, extraFields?, message?)`: `logApiError` で記録したうえで、タイムアウト（`TIMEOUT`）は HTTP 504、それ以外（4xx・429 を含む）は HTTP 502 で固定文言を返す。文言は `getErrorMessage` のもので、`message` を渡したときはそれを使う。
- `logDatabaseError(error, context?)`: Prisma の接続・到達不能・認証・初期化失敗（`P1000`・`P1001`・`P1002`・`P1003`・`P1008`・`P1010`・`P1011`・`P1017`・`P2024`・`P2037`、`ECONNREFUSED` 等のソケットコード、`P2039`（例外、下記）、`PrismaClientInitializationError`、`P2028`（例外、下記）、および `pg`/`pg-pool` の接続タイムアウト・クエリタイムアウト（`Query read timeout`）・プール枯渇・切断メッセージ）を判定して `{ ...context, type: 'DB_ERROR', code, err }`（固定の項目が context より後に来るので、context では上書きできない。`code` は例外から取れたものだけを出し、context の `code` は使わない。例外から取れないときは出さない）を、メッセージ `Database request failed` で `logger.error` に出して `true` を返す。該当しない例外は何もせず `false` を返す。
  - `P2039` の例外: `P2039` は DB 停止もクエリの誤りも同じコードで返るため、ここだけ `error.code` で判定できない（#428 に記録済み）。`error.meta.driverAdapterError.cause.originalCode`（SQLSTATE）だけを読み、`08` で始まるもの、`57P01`〜`57P03`、`53` で始まるものは 503、それ以外（`42601` など）は 500 にする。`error.message` は解析しない。meta が読めないときは 500 に倒す。
  - 切断メッセージには、`pg` の `Client has encountered a connection error and is not queryable`（接続が壊れたあとのクエリ。`$transaction` の途中で起きうる）を含む（#482）。
  - `P2028` の例外（#546）: Prisma はトランザクションの時間切れとコードの誤りを同じ `P2028` で返し、2 種類の時間切れをまとめて見分けられるコードや meta が無いので、ここは `error.message` で判定する。`Unable to start a transaction in the given time.`（開始待ちの時間切れ）と `cannot be executed on an expired transaction`（実行時間の時間切れ）は 503、それ以外（`Transaction already closed`、`Transaction not found` など）は 500 にする。
  - 判定の対象にしない経路（#474）。この判定を使う入口（`createDatabaseErrorResponse` か `logDatabaseError` を呼ぶ所。下の[「DB を使う入口」](#db-を使う入口)の表）は、次の経路を通らない。通るコードを足すときは、対象に含めるかを決め直す。
    - `$queryRaw` 系の `P2010`（認証失敗 `28P01`、DB 不存在 `3D000`、`57P01` などがこのコードになる）: `src/` で `$queryRaw` を使うのは `/readyz` だけで、`/readyz` はこの判定を使わず、すべての失敗を `DB_ERROR` にする。
  - `08` で始まる SQLSTATE は、モデルのクエリでは上の `P2039` の例外で 503 になる。`$queryRaw` 経由は上の `P2010` と同じ扱い。

- `createDatabaseErrorResponse(error, context?)`: `logDatabaseError` が `true` なら HTTP 503 の固定文言（`code` は `DB_UNAVAILABLE`）を返す。`false` なら `null` を返し、呼び出し元で 500（想定外）として扱う。

上流 API を呼ぶルート（`/api/weather`、`/api/scores`、`/api/conditions/tide`、`/api/locations/search`）は `createApiErrorResponse` を使っている。DB を使う入口は、次の節にある。

## DB のタイムアウト（`src/lib/prisma.ts`）

| 設定 | 値 | 打ち切るもの |
|---|---|---|
| `connectionTimeoutMillis` | 10,000ms | 接続の確立と、プールの空き接続を待つ時間 |
| `query_timeout` | 10,000ms | 1 回のクエリの応答を待つ時間 |

- 10 秒にする理由（#546）: 本番の DB（Neon）が autosuspend から復帰する時間は、[Neon の文書](https://neon.com/docs/connect/connection-latency)では通常数百 ms で、同じ文書の `pg` の例も接続タイムアウトを 10,000ms にしている。復帰で誤って打ち切らない余裕がある。本番では実測していない。
- `$transaction` には、別に Prisma の既定の上限（開始待ち `maxWait` 2 秒、実行 `timeout` 5 秒）がある。超えると `P2028` になる（扱いは上の `P2028` の例外）。
- トランザクションの中でクエリが打ち切られると、`ROLLBACK` が DB に届かないまま接続が返ることがある。トランザクションが終わっていない接続は、プールに戻さず閉じる。戻すと、次のリクエストの書き込みが同じトランザクションに入り、成功に見えて確定しない。
- トランザクションの中で DB が止まると、打ち切りまで 10 秒より長くかかる。クエリの打ち切り（10 秒）のあと、`ROLLBACK` の打ち切りも待つため、最悪 15〜20 秒になる（Prisma の既定の `timeout` 5 秒での実測は約 15 秒）。
- クライアントが打ち切っても、DB 側でそのクエリが止まるとは限らない。打ち切られた書き込みが、あとで反映されることがある。
- `/readyz` の 3,000ms の打ち切りは、これとは別にある。`prisma/seed.ts` と `scripts/` の接続には設定しない。

## DB を使う入口

リクエストから DB を使う入口は、次の 10 で全部（`prisma/seed.ts` と `scripts/` はリクエストの入口ではないので含めない）。DB を使う入口を足すときは、この表に足す。

DB 障害は「異常なエラー」なので、目標は、利用者に「一時的に使えない」ことが伝わり、ログに `DB_ERROR` が残ること（下の[「エラーの分類と扱い」](#エラーの分類と扱い)）。

| # | 入口 | 今、DB 障害のとき利用者に出るもの | 今のログ | 状態と、そろえる予定 |
|---|---|---|---|---|
| 1 | `/api/ports` | 503 `DB_UNAVAILABLE` | `DB_ERROR` | そろっている（`createDatabaseErrorResponse`） |
| 2 | `/api/favorites`（GET・POST・DELETE） | 503 `DB_UNAVAILABLE`。ただし、ID が UUID でない旧トークンの人は、セッションの読み取り（9）で ID を引き直せず、401 `Invalid session` | `DB_ERROR`。旧トークンの 401 は、9 のログに続いて `Session callback: Invalid user ID in token` と、ルートの `… favorites: Invalid user ID in session`（どちらも `error`） | そろっている（`createDatabaseErrorResponse`）。旧トークンの 401 は 9 の扱いの結果で、そのリクエストだけ。POST は回数制限の入口（`withUserRateLimit`）を先に通るので、ID が空のときは 401 `Unauthorized`（ログなし）。UUID でない文字列のときは、回数に数えたあとで 401 `Invalid session` |
| 3 | `/readyz` | 503 `{ "status": "not_ready" }`。成功は 30 分覚えるので、その間は障害中でも 200 | `DB_ERROR`（タイムアウトや `P2010` を含む、すべての失敗） | **独自の形**。診断用で「DB に届かない」を返すのが役目なので、変えない |
| 4 | メール確認（`POST /api/auth/verify-email`） | `error=unavailable`「一時的に利用できません。時間をおいてリンクを開き直してください。」 | `DB_ERROR`（トークンの削除の失敗だけは `warn`） | そろっている（`logDatabaseError`。`verifyToken` は照会の例外を投げ、ルートが判定する） |
| 5 | 新規登録（Server Action `signup`） | 「ユーザーの作成に失敗しました。時間をおいて再度お試しください。」。登録のあと確認トークンの作成だけが失敗したときは、`/auth/check-email?sent=0` | `DB_ERROR` を 1 件（確認トークンの作成の失敗も同じ。ただし、送信に失敗したあとのトークン削除の失敗は `warn`） | そろっている（`logDatabaseError`。古い行の削除は、DB 障害だけ投げ直して登録を止める。それ以外の失敗はログに残して登録を続ける） |
| 6 | パスワードのログイン（Server Action `authenticate`） | 利用者の照会が失敗すると「一時的に利用できません。時間をおいて再度お試しください。」。未確認の人への確認メール再送だけが失敗したときは、成功したときと同じ「メールアドレスが確認できていません。…」 | `DB_ERROR`（再送の失敗も同じ。ただし、送信に失敗したあとのトークン削除の失敗は `warn`） | そろっている（`logDatabaseError`。`authorize` の例外は、`authenticate` が `CallbackRouteError` の `cause.err` で判定する） |
| 7 | Google ログイン（`signInCallback`） | `/login?error=Configuration`「ログインに失敗しました。時間をおいて再度お試しください。」。DB 障害でない想定外の例外も同じ | `DB_ERROR`。想定外の例外は `Google sign-in error` | そろっている（`logDatabaseError`。`AdapterError` を投げる）。「登録時の方法で」の案内（`error=AccessDenied`）は、拒否と決めた経路だけ（[authentication.md](./authentication.md#4-google-oauth認証)） |
| 8 | Google ログイン直後の ID の照会（`jwtCallback`） | `/login?error=Configuration`「ログインに失敗しました。時間をおいて再度お試しください。」 | `DB_ERROR`（ほかに Auth.js の console の出力） | そろっている（`logDatabaseError` で残して投げ直す） |
| 9 | ID が UUID でない旧トークンの引き直し（`jwtCallback`、セッションの読み取り） | ログアウトしない（Cookie は残る）。そのリクエストだけ、ID が無いものとして扱う。次のリクエストで引き直す | `DB_ERROR`（ほかに `Session callback: Invalid user ID in token` の `error`） | そろっている。DB に届かないのは認証の失敗ではないので、トークンを捨てない。DB 障害でない例外は、Auth.js がセッションの読み取りの失敗として扱う |
| 10 | `/dashboard` の地点の解決（`resolveLocation`） | `locationId`・`portId`・座標で指定した地点を DB 障害で解決できないときは、既定の地点に落とさず、503 の文と「再試行」ボタンの画面（HTTP 200。[ページ全体の失敗](#dashboard-のページ全体の失敗)）。地点の ID の照会（お気に入りの登録状態）だけが失敗したときは、指定の地点を出し、お気に入りが未登録に見える | `DB_ERROR`（ID の照会の失敗も同じ） | そろっている（`logDatabaseError`。`resolveLocation` が DB 障害を投げ直し、`page.tsx` が受ける）。残り: 座標と `locationId` の指定で、ID が UUID でない旧トークンの人は、セッションの読み取り（9）で ID を引き直せず、回数制限の判定で 429 の文が出る（コードから読んだもので、実測していない）。9 の扱いは Cookie を残すだけなので、これは直らない。対象は ID が UUID でないトークンを持つ人だけ |

## 上流の応答が不正なとき

この節は今の実装の説明である。ADR-014 は、外部サービスの JSON に項目が無い・型が違うものを 500（③）にする（[決まりと今の実装の違い](#決まりと今の実装の違い)）。今は 502 で、次のとおり。

上流（OpenWeather・tide736・Google Maps Geocoding）が HTTP 200 を返しても、本文が JSON として解析できなければ（メンテナンス画面の HTML など）、`ApiClient` が `createApiError(502, …)` を投げる（`SERVER_ERROR`、`retryable: true`。[自動リトライはしない](#自動リトライの範囲)。`src/lib/api/client.ts`、#551）。上流メトリクスには `error.type: SERVER_ERROR` で 1 回だけ記録する。利用者に出るものは下の表のとおり。

本文の読み取りの途中で接続が切れるなど、解析より前の失敗は、ネットワークエラー（`NETWORK_ERROR`）になる。

OpenWeather が 200 を返しても、スコアに使う数値（風速・気圧）が有限の数値でなければ、不正な応答として弾く（`src/lib/openWeatherService.ts`、#414）。`createApiError(502, …)` を投げる（`SERVER_ERROR`、`retryable: true`。[自動リトライはしない](#自動リトライの範囲)）。弾いた応答はキャッシュに書かない。

tide736 も、応答がオブジェクトでない場合（`null`・プリミティブ・配列）や `status` が 1 でなければ `createApiError(502, …)` を投げる（`SERVER_ERROR`、`retryable: true`。自動リトライはしない。`src/lib/tideService.ts`、#470・#473）。弾いた応答はキャッシュに書かない。

tide736 は、存在しない港コード・都道府県コードにも HTTP 200・`status: 1` を返す。`tide.port` の全項目が `null` で、潮位はすべて 0 になる（2026-12-05 に実測、#479）。`tide.port.harbor_code` が `null`（またはキーが無い）なら、上流の障害ではなく入力の誤り（正常なエラー）として扱う（`UnknownPortError`、`src/lib/tideService.ts`）。応答はキャッシュに書かない。

- `/api/conditions/tide`、`/api/scores`: 港コードの形式の誤りと同じ HTTP 400。`error` は「Unknown prefectureCode or portCode」。ログは出さない。`/api/scores` で天気も失敗したときは、天気の失敗を返す
- `/`、`/dashboard`: 港コードは利用者の入力ではなく、固定の値か DB の値なので、起きればデータの食い違い（想定外のエラー）。下の表の画面と同じ扱いになる

Google Maps Geocoding API は、`ZERO_RESULTS` を 0 件の正常応答（`[]`）として扱い、異常 `status` は種別ごとに `ApiError` に分類する（`src/lib/googleMapsClient.ts`、#471）。弾いた応答はキャッシュに書かない。

- `OVER_QUERY_LIMIT` / `OVER_DAILY_LIMIT`: `ApiErrorType.RATE_LIMITED`（`retryable: false`。429 と同じく、上流が絞っているときはリトライしない（#317））。Google の [FAQ](https://developers.google.com/maps/faq) は、この 2 つをまとめて、キーの不足や誤り、課金の未設定、支払い方法の失効、自分で決めた上限の超過、割り当ての超過のどれでも返りうると説明している。status だけでは、上限に届いたのか、1日の上限か短い時間の上限かを区別できない。原因は `error` ログの `message` に入る status と理由で確かめる
- `REQUEST_DENIED` / `INVALID_REQUEST`: `ApiErrorType.CLIENT_ERROR`（`retryable: false`）
- `UNKNOWN_ERROR` 等: `ApiErrorType.SERVER_ERROR`（`retryable: true`、502。自動リトライはしない）

| 入口 | 利用者に出るもの |
|---|---|
| `/api/weather` | HTTP 502。`error` は「サーバーで問題が発生しました。サポートに連絡してください。」、`code` は `SERVER_ERROR` |
| `/api/scores` | HTTP 502。`error` は「サーバーで問題が発生しました。サポートに連絡してください。」、`code` は `SERVER_ERROR` |
| `/api/conditions/tide`（tide736） | HTTP 502。`error` は「サーバーで問題が発生しました。サポートに連絡してください。」、`code` は `SERVER_ERROR` |
| `/api/locations/search`（Geocoding） | HTTP 502。`code` は上流の分類に従う（`RATE_LIMITED` / `CLIENT_ERROR` / `SERVER_ERROR`）、`error` は `getErrorMessage` の固定文言。`RATE_LIMITED` だけは、待つ時間を言い切らない「ただいま場所の検索を利用できません。検索できる回数の上限に達した可能性があります。時間をおいてお試しください。今日は使えないこともあります。」にする。検索の画面は、`RATE_LIMITED` で `error` が空でない文字列のときこの文言を出し、ほかのエラーの応答では「検索に失敗しました」（401 は「ログインが必要です」）を出す |
| `/` | `src/proxy.ts` が `/dashboard` か `/login` へ転送するので、通常は届かない。`page.tsx` に `try/catch` は無く、描画で失敗すれば `app/error.tsx` が受ける（下の「[想定外の例外を受ける画面](#想定外の例外を受ける画面)」） |
| `/dashboard` | `page.tsx` が天気・潮汐の `ApiError` を受け、`API_ERROR` のログ（`endpoint: '/dashboard'`）を残して、失敗のステータスに合わせた文を描く（下の「[`/dashboard` のページ全体の失敗](#dashboard-のページ全体の失敗)」）。HTTP は 200。`ApiError` でない例外は投げて、`dashboard/error.tsx` が受ける（下の「[想定外の例外を受ける画面](#想定外の例外を受ける画面)」） |

アプリ側の[天気の呼び出し回数の上限](./api-integration.md#天気の呼び出し回数の上限)に届いたときは、上流を呼ばずに `createApiError(429, …)` を投げる。上流が 429 を返したときと同じ `RATE_LIMITED` で、`/api/weather` と `/api/scores` は HTTP 502、`/dashboard` は上の表の画面になる。上流の 429 とは、`error` ログの `message` が `OpenWeatherMap call limit reached in this app` であることで見分ける。

応答には、不正だった値も上流の本文も入れない（`message` はログにだけ残る）。点を付けられない値を 0 点として扱う案は採らない（点と説明文が食い違うため）。

## 潮汐とスコアの入力の形

`/api/conditions/tide` と `/api/scores` は、次の形でない値に HTTP 400 を返す（`src/lib/validators/`）。上流は呼ばず、ログも出さない。

| パラメータ | 通す形 |
|---|---|
| `prefectureCode` | 1〜2桁の数字。先頭に 0 を付けない（`2` は通り、`02` は 400。`0` は通る） |
| `portCode` | 1〜4桁の数字。先頭に 0 を付けない（`0` は通る） |
| `date` | 実在する `YYYY-MM-DD` で、日本時間の今日から7日後まで（過去の日付は 400）。省略すると今日 |

番号の書き方は、港のデータ（`code.csv`）に合わせている。`date` で絞るのは基準の日付だけで、`range` の週や月に含まれる日は絞らない。

同じパラメータが重複したときは、最初の値を使う。

## `/api/scores` の上流の呼び出し

`/api/scores` は、天気 API キーが未設定のとき `/api/weather` と同じく HTTP 503（`API_NOT_CONFIGURED`）を返す（#473）。スコアを計算するとき（キャッシュのミス、または `skipCache=true`）は、天気（OpenWeather）と潮汐（tide736）を並べて呼ぶ（`src/app/api/scores/route.ts`、#432）。互いに依存しないので、待ち時間は遅いほう 1 つぶんで済む。キャッシュにヒットしたときは、どちらも呼ばない。

失敗の扱い:

- どちらかが失敗したら、成功した側の結果は使わず、失敗を返す。HTTP ステータスとログは、下の[「エラーの分類と扱い」](#エラーの分類と扱い)に従う。失敗した結果はキャッシュに書かない
- 両方が失敗したら、潮汐でなく天気の失敗を理由にする。先に失敗したほうを選ぶと、同じ障害でも、エラーの分類が揺れるため、順番に呼んでいた頃に合わせて固定する
- 片方が失敗しても、もう片方が終わるまで待つ。成功した側は各サービスのキャッシュに載るので、再試行で無駄にならない

`/dashboard` の描画も、同じ規則（並べて呼ぶ、両方の失敗は天気を理由にする、片方が失敗してももう片方を待つ）で取得する（`src/app/dashboard/page.tsx`、#488）。

## エラーの分類と扱い

失敗を「誰が回復できるか」で3つに分け、分類ごとに HTTP ステータス、ログのレベル、通知を決める。分ける目的は、人が気づくべき失敗だけを通知の対象にし、通知を増やしすぎないことにある。3つの分類とステータスの対応はこのアプリ独自の決まりで、RFC の決まりではない（[ADR-014](../adr/014-error-response-contract.md)）。

ルートごとの現状は、ここに書かない（コードが変わるたびに食い違うため）。決まりと合っていないルートは issue で追う（未ログインの画面の例外は #429）。決まりと今の実装が違う所は、ルートごとではなく項目ごとに「決まりと今の実装の違い」へ書く。

### Go に置き換えたあとの決まり

| 分類 | 意味 | ステータス | ログ | 通知 |
|---|---|---|---|---|
| ① | 利用者が直せる | 4xx | INFO | しない |
| ② | サーバーや外部サービスの側の都合で起き、誰も何も直さなくても、時間がたてば回復する | 502・503・504 | ERROR（やり直しの途中は WARN） | 一定時間の発生の割合。外部サービスの回数の上限だけは1件目ですぐ |
| ③ | 開発者の対応が要る | 500 | ERROR | すぐ。原因（開発者が取るべき行動）ごとにまとめる |

- 分類は Go が決め、ログに書く。応答に分類の項目は足さない
- 予期していなかった失敗だけは、「場所＋原因の名前」ごとに通知する
- 利用者が取り消した要求は、分類の前に外し、INFO で1行だけ残す（499 と書く）。要求の context と、返ってきたエラーの両方が `context.Canceled` のときだけ外す
- 失敗の種類ごとの分類・ステータス・`type`・自動のやり直しは、ADR-014 の「4. 失敗の種類の一覧」にある。ここには写さない
- 応答の本文は RFC 9457（`application/problem+json`）。画面は `type` を見て、知らない値ならステータスで文を選ぶ。待つ時間が分かる 429・503 には `Retry-After` を付ける（ADR-014 の2・3節）
- 自動のやり直しの回数・時間・間隔は ADR-014 の5節。どの失敗をやり直すかは、ADR-014 の4節の表の「自動でやり直す」列にある

### 今の実装

今の Next は、分類を「正常なエラー・異常なエラー・想定外のエラー」と呼ぶ。上の ①・②・③ にそれぞれ当たる。ただし、ステータスと扱いは、下の「決まりと今の実装の違い」のとおり、決まりとそろっていない所がある。

| | 正常なエラー（①） | 異常なエラー（②） | 想定外のエラー（③） |
|---|---|---|---|
| 何か | 利用者の操作が原因で、起きるのが正常なもの（入力不正、未ログイン、対象なし、重複、回数制限、件数の上限） | システムの外や基盤が原因で、起こりうると分かっているもの（外部 API の障害、DB・Redis・メール送信の障害） | 本来起きないもの（コードの誤り、データの食い違い、画面の例外） |
| HTTP | 400 / 401 / 404 / 409 / 413 / 422 / 429 | 502 / 503 / 504。上流が 4xx を返しても、利用者には 502 を返す（`/dashboard` の画面は 500 の文。[ページ全体の失敗](#dashboard-のページ全体の失敗)） | 500 |
| 利用者への表示 | 何を直せばよいかが分かる固定の文言 | 「一時的に使えない。時間をおいて再試行」の固定の文言。上流の応答本文は出さない | 汎用の文言とエラーID（digest）。`error.message` は出さない |
| ログ | 出さない。回数制限と、不正な値の繰り返しだけ `warn` | 最終的に失敗したとき `error`。リトライ中は `warn`。同じ障害が続くときは間引く（Redis の例） | `error`（スタック付き） |
| リトライ | しない。429 は `Retry-After` のあとに利用者が再試行する | 自動リトライは HTTP の層の失敗のうち対象のものだけ（指数バックオフ、最大3回。[自動リトライの範囲](#自動リトライの範囲)）。上流の 429 と、本文の検証で弾いたもの（#317）、本文が壊れた JSON だったもの（#551）はしない | しない |
| 通知 | しない | 1件ごとにはしない。率で検知する（ADR-005 の 5xx 率・外部 API エラー率） | 1件でも人が気づけるようにする（`error` ログ。通知の経路は #283・#284 で入れる） |

お気に入りの件数が1人あたりの上限に達したときの `POST /api/favorites` は 422 `{"error":"Favorites limit reached"}`。入力の検証（400）のあと、`locations` を作る前に判定する。登録済みの地点の再登録でも、上限に達していれば 409 でなく 422 を返す。

次のルートは、本文の大きさに上限を設け、超えたら 413 `{"error":"Payload too large"}` を返す。大きさは `Content-Length` でなく、実際に届いたバイト数で数え、上限を超えたところで読むのをやめる（`src/lib/requestBody.ts` の `readBodyWithin`）。

| ルート | 上限 | 判定の順 |
|---|---|---|
| `POST /api/favorites` | 4,096 バイト | 回数制限（429）のあと、入力の検証（400）と DB の問い合わせの前 |
| `POST /api/auth/verify-email` | 4,096 バイト | 回数制限（303）のあと、トークンの照会の前 |
| `POST /api/auth/*`（Auth.js のルート。ログイン、ログアウトなど） | 4,096 バイト | Auth.js に渡す前 |
| `POST /api/client-errors` | 21,724 バイト | 回数制限（429）のあと、入力の検証（400）の前 |

4,096 バイトは、通常の本文の大きさに対して十分な値として決めた。根拠は `src/lib/requestBody.ts` のコメントにある。

`src/proxy.ts` を通る要求の本文は、128KB（131,072 バイト）まで読む（`next.config.mjs` の `experimental.proxyClientMaxBodySize`）。Next.js は、超えた要求を拒まず、超えた分を落としてルートに渡す。落ちるのは塊（最大 64KB）の単位なので、残りは 64KB を超え、proxy を通る `POST /api/favorites` と `POST /api/client-errors` は 413 を返す。Server Action（登録とログイン）の本文もここを通る。通常は 2KB に満たない。128KB を超えると、本文の解析に失敗して 500 になる。この上限より大きな本文を受け取るルートや Server Action を足すときは、値を見直す。

回数制限（429）の `warn` には、ルート名（`routeName`）と利用者 ID（`userId`）を載せる（`src/lib/rateLimit.ts` の `withUserRateLimit`。#476）。

利用者ごとの回数制限は、セッションの `user.id` を数えるキーにする。`user.id` が空白以外の文字を含む文字列のときだけ数える。無い、空、空白だけ、文字列でない（真偽値など）ときは、未ログインとして扱う（`src/lib/rateLimit.ts` の `isValidUserId`。#472）。

- `withUserRateLimit`（API ルート）: 401 `{"error":"Unauthorized"}` を返し、ハンドラを呼ばない
- `isUserRateLimited`（`/dashboard` の座標指定と `locationId` 指定）: 上限を超えたときと同じく、429 の文を出す

境目の判断:

- 「利用者が直せるか」で正常（①）かどうかを決める。直せないものは、利用者の操作が引き金でも異常（②）か想定外（③）に入れる
- 起こりうると分かっていて、コードに対処があれば異常（②）。対処が無い、または対処の外側で起きたものは想定外（③）
- `/dashboard` の描画で受けた上流の障害と、地点の解決の DB 障害は、HTTP 200 の画面で返す（ログは `API_ERROR` と `DB_ERROR`）。5xx の割合には数えられない
- そのうち本文の検証で弾いたもの（502）は、上流のエラー率でも成功として数える（[observability.md](./observability.md)）。どの率にも入らず、`API_ERROR` のログでだけ分かる
- 想定外を 500 以外で返さない。異常を 500 で返さない。この2つが逆になると、通知が鳴るべきでないときに鳴り、鳴るべきときに鳴らない
- 設定の誤り（API キーの未設定など）は、人が直すものなので、今の実装では異常（②）として扱い、`error` を出す。`/dashboard` の画面だけは、キーの設定なしと上流の 4xx（408 と 429 を除く）を 500 の文にする。ADR-014 は、外部サービスに API キーを断られたものを ③（500）にする。キーや必須の環境変数が無いときは、Go が起動しないので応答の話に入らない（[決まりと今の実装の違い](#決まりと今の実装の違い)）。例外として、中継の設定の誤りは 500（③）にする

画面（ブラウザ）の例外は、想定外に入る。ブラウザの `logger` は console に出すだけでサーバーに届かない。そこで、画面の例外は `reportClientError`（`src/lib/clientErrors.ts`）でサーバーの受け口（`POST /api/client-errors`）に送り、サーバーの構造化ログ（`error`）に残す。

- 送るもの: 画面の描画の例外（`dashboard/error.tsx`、`MapErrorBoundary`。`app/error.tsx` と `global-error.tsx` が受けた例外は、`reportError` で `window` の `error` に流し、`window-error` として送る。`/dashboard` の上流の障害と地点の解決の DB 障害は `page.tsx` が受けるので、ここには届かない）と、握りつぶされた例外（`window` の `error`、`unhandledrejection`）。通信失敗など、再試行で足りる異常は送らない。届けたいものだけ、`reportClientError` を呼ぶ
- 認証: ログイン中のみ。未ログインは 401。利用者 ID は本文でなくセッションから取る。未ログインの画面（`/login` など）の例外は届かない（#429）
- 回数: 利用者ごとに 1 分 60 件。超えたら 429
- 大きさ: 本文は 21,724 バイトまで。超えたら 413。この値は、項目の上限をすべて満たした最大の本文（日本語を含む）が必ず通るように決めた。計算の根拠は `src/lib/clientErrors.ts` のコメントにある
- 形: 項目は `source`、`message`、`name`、`stack`、`componentStack`、`digest`、`path` の 7 つだけ。ほかの項目があれば 400。各項目の長さの上限は、`message` 500、`name` 100、`stack` 4,000、`componentStack` 2,000、`digest` 100、`path` 200 文字で、超えたら 400。値はログの `clientError` の中に閉じ込め、ログの本体メッセージには混ぜない
- ブラウザ側: 1 回のページ表示で 5 件まで。URL はパスだけ送る（クエリとハッシュにはトークンが載りうる）
- `digest` があるものは、サーバーの描画で起きた例外で、Next.js がサーバーのログにも出している。`digest` をキーにすると、両方のログを突き合わせられる
- 送った値（`message`、`stack`）は利用者が自由に作れる。ログを読む側と通知の条件に使う側は、信頼できる値として扱わない

### `/dashboard` のページ全体の失敗

`page.tsx` が受けた失敗は、ページ全体に文を1つ出す。文と「再試行」は [ADR-015](../adr/015-screen-error-handling.md) の2節の表のとおりで、どの行の文を使うかは次で決める（`src/app/dashboard/page.tsx`）。画面の HTTP は 200 のまま。応答の `instance` が無いので、お問い合わせ番号は出さない。

| 失敗 | 使う文 | 再試行 |
|---|---|---|
| 天気・潮汐の時間切れ、通信の失敗、上流の 5xx と 408、回数の上限（アプリ側の天気の上限も） | 502〜504 | 出す |
| 天気・潮汐の上流の、408 と 429 以外の 4xx（API キーや送り方を断られた）、天気の API キーの設定なし | 500 | |
| 天気・潮汐の JSON の不正のうち、`ApiError` で弾いたもの（天気の風速・気圧が有限の数値でない、潮汐の本文がオブジェクトでない、`status` が 1 でない） | 502〜504（決まりは 500。[決まりと今の実装の違い](#決まりと今の実装の違い)） | 出す |
| 頼んだ場所: DB につながらない | 503 | 出す |
| 頼んだ場所: 回数の上限 | 429（秒数なし） | |
| 頼んだ場所: ほか（場所が無い、ID や座標の形が違う、`lat` と `lng` の片方だけ、近い港が無い、場所や港を引くときの想定外の失敗） | 「この場所を表示できませんでした。」 | |

- 天気と潮汐の両方が失敗したら、天気に合わせる
- 天気・潮汐の JSON に、上の表のほかの項目が無いとき（`coord`、`weather[0]`、`tide.chart` など）は、`ApiError` でない想定外の例外になり、[`dashboard/error.tsx`](#想定外の例外を受ける画面) が 500 の文を出す
- 頼んだ場所を読めないときは、既定の地点の結果を出さず、天気も潮汐も取りに行かない。場所を選ばずに開いたときだけ、既定の地点（東京湾（芝浦））を出す
- 指定が2つ以上あるときは、`locationId`、`portId`、座標の順に1つだけを使う。上の順位の指定を読めなくても、下の順位の指定には進まない
- 座標は十進数だけを読む（前後の空白は許す）。`0x10`、`1e2`、`Infinity`、`35,68` は形が違うものとして扱う。同じ名前が2回ある URL（値が配列で届く）では、`locationId`・`portId`・`lat`・`lng` は形が違うものとして扱い、`name` は無いものとして座標を名前にする
- 回数の確認（`isUserRateLimited`）で起きた想定外の例外（ログインの確認の失敗など）は、場所を読めない失敗に入れない。そのまま投げ、[`dashboard/error.tsx`](#想定外の例外を受ける画面) が 500 の文を出す

### 想定外の例外を受ける画面

描画の途中で起きた想定外の例外は、次の画面が受ける。画面の動きは [ADR-015](../adr/015-screen-error-handling.md) の5節の決まりのとおり。

| 失敗した場所 | 受ける画面 |
|---|---|
| root layout（`src/app/layout.tsx`）と、`src/app/error.tsx` 自身 | `src/app/global-error.tsx` |
| `/dashboard` のレイアウト（ヘッダー、サイドバー）と、`/dashboard` 以外のページ（`/login`、`/register`、`/auth/*`。`/` は転送されるので、通常は届かない） | `src/app/error.tsx` |
| `/dashboard` のページ | `src/app/dashboard/error.tsx`（ヘッダーとサイドバーは残る） |

3つとも「サーバーで問題が発生しました。」を出し、「再試行」は出さない。Next.js の `digest` があるときだけ「エラーID: …」を出す。例外の文は出さない。

`/dashboard` のエラー画面は、別の地点を選ぶと（URL のクエリが変わると）外れ、選んだ地点を描き直す。

### 決まりと今の実装の違い

「Go に置き換えたあとの決まり」に今の実装がまだ合っていない所。Go に置き換えるまで、各行は今の実装のままである。「今の実装」は、2026-12-28 の develop（d49a4ba）のコードで確かめた。中継の分は、そのあと 2026-12-29 の PR #658 で変えた。

| 項目 | 決まり（ADR-014） | 今の実装 |
|---|---|---|
| 応答の本文 | `application/problem+json`。`type`、`instance`（`/errors/{trace_id}`） | `{ "error": ... }` の JSON で、`code` と `status` が付くものと付かないものがある。`code` が付くのは、上流の失敗（`createApiErrorResponse`）、DB の失敗（`createDatabaseErrorResponse`）、`API_NOT_CONFIGURED` の 503 など。入力の誤りの 400 の多くと、お気に入り・`/api/scores`・`/api/ports` の 500 には付かない。`type`・`instance` は無い（`src/app/api/`、`src/lib/apiErrorUtils.ts`）。Go の仕様（`openapi/fishing-api.yaml`）も `application/json` の `ErrorResponse` で、`problem+json` ではない |
| 値が決まりに合わない | 422 `/problems/validation`。項目ごとの誤りの一覧（`errors`）を付ける | 400 `{"error":"Invalid request"}` など。項目ごとの一覧は無い（`src/app/api/favorites/handlers/addFavorite.ts`、`src/app/api/client-errors/route.ts`） |
| お気に入りに登録済み | 409 `/problems/already-favorited`。登録済みの場所の `locationId` を付ける | 409 `{"error":"Already added to favorites","locationId":...}`。`locationId` は今も付いている（`addFavorite.ts`）。`type` は無い |
| お気に入りの件数の上限 | 422 で `type` は `/problems/favorites-limit`。画面は `type` で見分ける | 422 `{"error":"Favorites limit reached"}`。画面は「422 なら件数の上限」と判定する（`src/hooks/useFavoritesOptimistic.ts`） |
| `Retry-After`・`Allow` | 429・503 のうち待つ時間が分かるものに `Retry-After`、405 に `Allow` を付ける | `Retry-After` を付けるのは、このアプリの回数制限の 429 だけ（`src/lib/rateLimit.ts`）。503 には付けない。405 を返すコードは `src/app/api/` に無い（Next.js の既定の応答は、この文書では確かめていない） |
| 外部サービスに API キーや送り方を断られた | 500（③） | 上流の 4xx は 502（`CLIENT_ERROR`）。`createApiErrorResponse` が 4xx も 502 にする。`/dashboard` の画面だけは、決まりに合わせて 500 の文にする |
| 外部サービスの JSON に項目が無い・型が違う | 500（③） | `ApiError` で弾いたものだけが 502（`SERVER_ERROR`、`retryable: true`。自動リトライはしない）。`/dashboard` の画面も 502 の文と「再試行」になる。ほかの項目が無いときは想定外の例外で、500（`/dashboard` は 500 の画面）になる。[上流の応答が不正なとき](#上流の応答が不正なとき) |
| 外部サービスの回数の上限 | 503（②） | 上流の 429 と、Geocoding の `OVER_QUERY_LIMIT`・`OVER_DAILY_LIMIT` は `RATE_LIMITED` で、利用者には 502。アプリ側の天気の呼び出し回数の上限も 502 |
| ① のログ | INFO | 出さない。回数制限と、不正な値の繰り返しだけ `warn` |
| 外部サービスの回数の上限の通知 | 1 件目ですぐ通知する | 率で検知する（ADR-005 の 5xx 率・外部 API エラー率）。1 件目では通知しない |
| 自動のやり直し | Go から外部サービスへの要求は、全体 10 秒、1 回 3 秒、初回を含めて最大 3 回、0.2 秒・0.5 秒＋ばらつき（ADR-014 の5節）。やり直すかどうかは、ADR-014 の4節の表の「自動でやり直す」列 | Next から上流への要求は、1 回 10 秒で全体の上限は無い。最初の呼び出しのあとに最大 3 回（合わせて 4 回）。100・200・400ms でばらつきは無い。408・500・502・503・504 が対象（`src/lib/api/client.ts`、`retryStrategy.ts`、`types.ts`） |
| 利用者が取り消した要求 | 分類の前に外し、INFO で 1 行（499） | 特別扱いは無い（`client.ts` が `AbortError` を `TIMEOUT` にするのは、自分の期限切れのとき） |
| 画面の文の選び方 | `type`、なければステータス。4xx の既定の文と、通信が切れたときの既定の文を置く | 画面ごとにステータスか `code` で選ぶ。`type` は読まない。例: 場所の検索は 401 と、`code` が `RATE_LIMITED` で `error` が空でない文字列のものだけを見分け、ほかは「検索に失敗しました」（`src/hooks/useLocationSearch.ts`） |
| 通知 | ADR-005 の 5xx の割合の通知を、この決まりの分け方に置き換える。通知を作るときに ADR-005 と [observability.md](./observability.md) も直す。新しい通知ができるまで、今の通知は残す | ADR-005 の 5xx 率・外部 API エラー率のまま。通知の経路はまだ無い（#283・#284） |
| 必須の環境変数や API キーが無いとき | 応答の前の話。Go はエラーログを出し、起動しない（Fishing-api #91、2026-12-19 のオーナーの決定）。応答は決めない。キーが間違っている・取り消されたときは、「API キーや送り方を断られた」の 500 | Next は、天気の API キーが無いとき 503（`API_NOT_CONFIGURED`。`/api/weather`、`/api/scores`）、場所の検索の API キーが無いとき `/api/locations/search` が 503（同じ `code`）を返す。決まりに合わせて変えることはしない。中継の設定（`INTERNAL_TOKEN_SECRET`、`FISHING_API_BASE_URL`）の誤りは、起動時でなく呼ぶときに 500 |

DB に届かない失敗の 503（`DB_UNAVAILABLE`）、外部サービスの時間切れの 504、本文が JSON として読めない上流の 502（自動でやり直さない）は、決まりと同じ。

## Fishing-api（Go）への中継

Next の Route Handler が Go を呼ぶときの決まり（#536、2026-12-06）。決めた理由は Fishing-api の [ADR 0009](https://github.com/kazumadev619-dev/Fishing-api/blob/main/docs/adr/0009-phase4-deployment-and-internal-token.md) にある。エラーの応答の決まりは [ADR-014](../adr/014-error-response-contract.md)。今は共通部分（`src/lib/api/internalToken.ts`、`src/lib/api/fishingApiRelay.ts`）だけがあり、呼び出す Route Handler は無い（weather と tide の切り替えは #537）。

### 内部トークン

| 項目 | 値 |
|---|---|
| 形式 | JWT（HS256） |
| ヘッダ | `X-Internal-Token` |
| `iss` / `aud` | `fishing-app` / `fishing-api` |
| `sub` | `auth()` で確かめた user.id（Go は UUID でなければ 401） |
| `iat` / `exp` | 発行時刻 / 発行から 60 秒 |
| 鍵 | 環境変数 `INTERNAL_TOKEN_SECRET` の UTF-8 のバイト列のまま（base64 などは解かない）。32 バイト以上 |

要求ごとに作る。`INTERNAL_TOKEN_SECRET` は起動時には必須にしない。

### 応答

期限は 12 秒で、本文の読み取りまで含む。Go の全体の上限（10 秒。ADR-014 の5節）より長くし、Go の 504 と番号を受け取れるようにする。やり直しはしない。リダイレクトは追わない（`src/lib/api/fishingApiRelay.ts`）。

| Go の結果 | Next の応答 | ログ |
|---|---|---|
| 200・400・404・405・409・413・422・429 | ステータス、本文、`Content-Type`、`Cache-Control`、`Retry-After`、`Allow` をそのまま返す | 出さない。ただし、`Content-Type` が `application/problem+json` でない（`; charset=…` と大文字小文字の違いは問わない）404・405 は、`error`（`type: 'API_ERROR'`、`endpoint`、`goStatus`） |
| 500・502・503・504 で、`application/problem+json` の本文に `/errors/{番号}` の形の `instance` がある | 同上 | `error`（`type: 'API_ERROR'`、`endpoint`、`goStatus`、`reference`） |
| 500・502・503・504 で、上の形でない | ステータスと `Retry-After` を残し、本文は Next が作り直す。番号は、Go の `instance` が読めればそれ、読めなければ Next のもの | 同上に、作り直した理由（`rebuilt`: `not_problem_json` か `no_valid_instance`）を足す。Go の本文は書かない |
| それ以外（401・403・3xx など） | 500。番号は、Go の `instance` が読めればそれ、読めなければ Next のもの。Go の本文はほかに入れない | `error`（`goStatus`、`reference`） |
| 繋がらない、本文の途中で切れる | 502 | `error`（`reference`。原因のコードがあれば `causeCode`。例外の文は書かない） |
| 期限切れ | 504 | `error`（`reference`） |
| `INTERNAL_TOKEN_SECRET` が無いか 32 バイト未満、`FISHING_API_BASE_URL` が無いか、http(s) の URL でないか、認証情報・空白・制御文字・`?`・`#` を含む | Go を呼ばず 500 | `error`（`reference` と変数名を含む。値は出さない） |

Next が作る応答は `application/problem+json` で、項目は `type`（`about:blank`）、`title`（ステータスの名前）、`status`、`instance` だけである。内部の接続先、設定の名前、例外の文は入れない。番号は Next の trace_id で、トレースを送らない環境では乱数にする。同じ番号を、ログの `reference` に書く。自動で Next の実装には戻さない。

呼び出し側のコードの誤り（Go を呼ばない、呼び出しの前後で例外、`userId` が空）は、502 にせず例外を投げる（想定外のエラーとして 500）。

Go の仕様（`openapi/fishing-api.yaml`）は、今は `application/json` で、応答のステータスは 400・401・500・502・503・504。例外は、`/api/locations/search`（400・401・500・502・504で、503 は無い）と、`/api/ports`（401・500・503）。エラーの形を problem+json に直し、Next の写しと型（`src/lib/api/fishing-api.gen.ts`）も取り直す（ADR-014 の「結果」）。

画面は、応答が `application/problem+json` として読めないとき（手前のプロキシが返した HTML の 502 など）も、ステータスで文を選ぶ（ADR-014 の3節）。

## ベストプラクティス

### 1. エラー型ごとに異なる対応をする

```typescript
if (error instanceof ApiError) {
  if (error.type === ApiErrorType.TIMEOUT) {
    // タイムアウト特有の処理
  } else if (error.type === ApiErrorType.RATE_LIMITED) {
    // レート制限特有の処理
  }
}
```

### 2. ユーザーに適切なメッセージを表示

文言は自分で書かず、`getErrorMessage(error)`（`src/lib/apiErrorUtils.ts`）を使う。`/dashboard` のページ全体の失敗は、`getFailureMessage({ status })`（`src/lib/utils/failureMessage.ts`）を使う。

```typescript
import { getErrorMessage } from '@/lib/apiErrorUtils';

if (error instanceof ApiError) {
  return getErrorMessage(error);
}
```

### 3. エラーログを構造化する

`logApiError(error, { endpoint: '/weather' })` を使う。`console.error` に書かない。

## まとめ

新しいエラーハンドリング機構により：

✅ **タイムアウトが自動的に処理される**
✅ **一時的なエラーは自動的にリトライされる**
✅ **エラーの種類で異なる対応ができる**
✅ **ユーザーに適切なメッセージを表示できる**
✅ **デバッグが容易になる**
