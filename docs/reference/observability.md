# 計測（OpenTelemetry）

> - **状態**: 仕様（正）
> - **対応する実装**: `src/instrumentation.ts`、`src/lib/telemetry/`、`src/lib/api/client.ts`（`ApiClient.request`）、`src/lib/cache/helpers.ts`（`withCache`）、`src/lib/logger.ts`（`formatters`・`serializers`・`mixin`・`redact`）、`src/app/dashboard/page.tsx`（スポット取得ログ）、`k8s/config.env`
> - **最終確認**: 2026-12-24（天気の呼び出し回数の上限で送らなかったときは記録しないことを足した）。2026-12-07（#366 で、秘密の値を伏せる8パスを書いた。#561 で、全項目のメールアドレスを伏せるようにした）。2026-12-06（#547 で、例外の中のメールアドレスを伏せる扱いを足した。#551 で、HTTP 200 で本文の JSON が壊れた応答をエラーとして数えるようにした）。2026-12-05（#482 で、本文の検証で弾いた天気・潮汐の応答も成功として数えることを足した）。2026-11-28（#496 の本番確認 A〜E の結果を反映し（C の上流スパンのクエリは一部のみ確認、残りは継続観察）、`/dashboard` のスポット取得ログとダッシュボード・アラートでの利用名を追加）

アプリが何を、どこで、どんな名前で計測しているかを書く。監視の構成（Grafana Cloud と Alloy）を選んだ理由は [ADR-005](../adr/005-monitoring-platform.md) にある。ダッシュボードとアラートはここに書いた名前を使うので、名前やラベルを変える PR は、この文書と fishing-infra のダッシュボードも直す。

範囲は #283 の「着手前の決定（2026-11-27）」で絞った。DB クエリの時間、接続プールの使用数、利用状況のカウンターは、Next では計測しない。バックエンドを Go に移す段7（Fishing-api #31）で入れる。

## SDK の起動と送り先

Next がサーバーの起動時に `register()`（`src/instrumentation.ts`）を1回呼ぶ。次の2つを満たすときだけ、`startTelemetry()`（`src/lib/telemetry/sdk.ts`）が `@opentelemetry/sdk-node` の `NodeSDK` を起動する。

- `NEXT_RUNTIME` が `nodejs`（Edge では起動しない）
- `OTEL_EXPORTER_OTLP_ENDPOINT` が空でない

ローカル、テスト、CI では送り先を設定しないので、SDK は起動しない。

| 環境変数 | 本番の値（`k8s/config.env`） | 意味 |
|---|---|---|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://k8s-monitoring-alloy.monitoring.svc.cluster.local:4318` | 送り先（`monitoring` の Alloy、OTLP/HTTP）。消すと SDK を起動しない |
| `OTEL_LOGS_EXPORTER` | `none` | OTLP でのログの送信を止める。ログは stdout から Loki に入る |

- サービス名は `fishing-conditions-app`
- トレースは OTLP/HTTP（protobuf）で送る。メトリクスは SDK の既定（OTLP、60秒ごと）で送る。最初に記録するまでは、メトリクスを送らない
- 送り先に届かなくても、アプリは動く。送信の失敗はログに出ないので、届いていないことには Grafana Cloud にデータが来ないことで気づく（`k8s/README.md` の環境変数の表）

## トレース

自前のスパンは作らず、Next に組み込みのスパンを使う。standalone のイメージを手元で起動し、OTLP の受信サーバーの代わりに置いたサーバーに届いたのを確かめた主なスパンは次のとおり。

| 何か | スパンの例 |
|---|---|
| 画面の描画 | `GET /dashboard`、`render route (app) /dashboard`、`build component tree` |
| API ルート | `GET /api/weather`、`GET /api/scores`、`GET /api/conditions/tide`、`GET /api/locations/search` |
| 上流への fetch | `fetch GET https://api.openweathermap.org/data/2.5/weather`（クエリは消す） |
| proxy | `middleware GET` |

### 送るものと送らないもの

- トレースは 100% 送る（ADR-005）。外から来た `traceparent` の sampled=0 には従わない
- `/healthz`・`/readyz`・`/api/auth/session` のスパンは送らない。sampler が、開始時の `http.target` のパス（クエリを除く）で判定する。完全一致で比べるので、`/healthzz` は送る。子のスパンも親に従って落ちる
- `/api/auth/session` は、画面を開くたびの `useSession` で呼ばれて数が多いので落とす（#504）。パスだけで判定するので、メソッドは問わない。ログイン（`/api/auth/signin`、`/api/auth/callback/*`）など、ほかの `/api/auth/*` は送る
- 落としたパスは、Tempo から作る span metrics にも入らない。`/api/auth/session` の失敗は、5xx の割合のアラートでは分からない（分子にも分母にも数えない）。このパスで出たログの `trace_id` は、Tempo に無い

### URL のクエリを消す範囲

上流の URL には API キー（`appid`・`key`）が、受けた要求の `http.target` にはメール確認のトークンなどが入る。そのため、span processor（`stripUrlQuery`）が、スパンの開始時に次のものから `?` 以降を消す。

- スパンの名前（`fetch GET <url>` など）
- 開始時に付いている文字列の属性すべて（`http.url`、`http.target`、`next.span_name` など）。属性の名前で決め打ちしないのは、`next.span_name` のように URL を持つ属性があとから増えうるため

次のものからは消さない。

- 開始のあとに付く属性。いまの経路で開始のあとに付くのは、状態コード、route、`error.type` だけ
- 例外イベント（`exception.message`、stacktrace）。いまの経路では、例外の文言に URL は入らない（推測を含む。すべての経路は確かめていない）

## メトリクス

| OTel の名前 | 種類 | ラベル | 記録する場所 |
|---|---|---|---|
| `fishing.upstream.request.duration` | ヒストグラム（秒） | `server.address`（`api.openweathermap.org`・`tide736.net`・`maps.googleapis.com`）、`error.type`（失敗したときだけ。`ApiErrorType` の値） | `ApiClient.request`（`src/lib/api/client.ts`） |
| `fishing.cache.lookups` | カウンター | `cache.prefix`（`weather`・`tide`・`location`・`score`）、`cache.result`（`hit`・`miss`） | `withCache`（`src/lib/cache/helpers.ts`） |

Prometheus での名前は `fishing_upstream_request_duration_seconds_{bucket,count,sum}` と `fishing_cache_lookups_total`、ラベルの `.` は `_` になる（2026-11-28 本番で確認済み）。本番では Alloy により `cluster="fishing-pi"`・`job="fishing-conditions-app"` などのラベルが付く。

### 上流の所要時間

- HTTP 1回ごとに記録する。リトライも1回ずつ数える（リトライも上流のクォータを使うため）。リトライの待ち時間は含めない
- 呼び出し数とエラー数は、`_count` を `error.type` で分けて数える
- バケットは 0.025、0.05、0.1、0.25、0.5、1、2.5、5、10 秒。上流の実測（35〜93ms、[perf/2026-11-22-api-baseline.md](../perf/2026-11-22-api-baseline.md)）とタイムアウト（10秒）から決めた
- 次のものは成功として数える。HTTP は成功していて、`ApiClient.request` のあとで失敗になるため
  - Google Geocoding が HTTP 200 の本文で返す異常の status（`OVER_QUERY_LIMIT` など）。`src/lib/googleMapsClient.ts` が `ApiError`（`RATE_LIMITED`・`CLIENT_ERROR` など）を投げるが、メトリクスには出ない
  - OpenWeather の風速・気圧、tide736 の応答の形と `status` の検証で弾いたとき（本文の検証は `ApiClient.request` のあと）
- HTTP 200 で本文の JSON が壊れていたときは、成功ではなく `error.type: SERVER_ERROR` で 1 回数える（#551）。本文の読み取り中の切断は `NETWORK_ERROR`
- API キーが未設定で呼ばなかったときは記録しない
- [天気の呼び出し回数の上限](./api-integration.md#天気の呼び出し回数の上限)に届いて送らなかったときは記録しない

### キャッシュのヒット／ミス

- `withCache` がキャッシュを引くたびに1回数える。Redis が使えないときと、読み取りや JSON の解析に失敗したときも、`miss` として数える（`src/lib/cache/client.ts` の `get`）
- `skipCache` の経路と、同じキーへの相乗り（#433）は、キャッシュを引かないので数えない

### ラベルに入れないもの

系列数を増やさないため、スポット（港コード、座標）とエンドポイントはラベルにしない。キャッシュはキーの先頭（種類）だけをラベルにする。スポットごとの取得数は、メトリクスではなく Loki のログで数える（#496）。

## ログ

### レベル

`level` は文字列（`info`・`warn`・`error` など）で出す（`src/lib/logger.ts` の `formatters.level`）。Pino の既定の数値のままだと、Grafana の Loki 画面で `UNK` と表示され、レベルで絞り込めないため（#506）。Loki では `| json | level="error"` で絞り込む。

### 秘密の値

次の8パスの値は `[REDACTED]` にして出す（`src/lib/logger.ts` の `redact`、#366）。

| 位置 | パス |
|---|---|
| ログに渡した項目の一番上 | `password`、`password_hash`、`token`、`accessToken`、`refreshToken` |
| 1段下（`user.password` など） | `*.password`、`*.password_hash`、`*.token` |

これ以外は対象外で、値がそのまま出る。1段下の `accessToken`・`refreshToken`、2段以上下の項目、別の名前のキーが当たる。

### ログの中のメールアドレス

ログに渡した全項目の文字列と、メッセージ（`msg`）の中のメールアドレスは、`al***@example.com` の形（`maskEmail`）に伏せて出す（`src/lib/logger.ts` の `formatters.log` と `serializers`、#547・#561）。入れ子のオブジェクトと配列まで対象にする。呼び出し側の `maskEmail` の書き忘れや、例外の文言・外部の入力に生のアドレスが入ることがあるため。

例外は `err` か `error` キーで渡す。この2つは例外の `message`・`stack`・`cause`・追加の項目（Prisma の `meta` など）と、Error でない値（Resend のエラー応答など）まで伏せる。ほかのキーに Error を渡すと、`message` と `stack` は出力に載らない。

引用符で囲んだローカル部（`"alice secret"@example.com`）も伏せる（引用符の中に `@` や改行があるものは対象外）。getter や `toJSON` が例外を投げて直列化できない値は、元の値を出さずに `[Unserializable]` にする（その値だけで、ほかの項目は残る）。ログの出力で例外を出さないため。循環参照は `[Circular]` にする。

対象外は次のとおり。

- オブジェクトのキー名
- `child()` に渡した項目（`err`・`error` キーは伏せる）。pino は `formatters.log` を通さない。いまのアプリは `child()` を使っていない
- URL エンコードされた形（`%40`）と、英数字以外の文字を含むドメイン（日本語ドメインをそのまま書いた形など）
- ローカル部が ASCII 以外のアドレス（`josé@example.com` など）、ドットの無いドメイン（`root@localhost`）、IP リテラル（`bob@[10.0.0.1]`）。伏せずに出る
- 引用符で囲んだローカル部の直前に `'` がある形（`'"a b"@example.com`）。`'` は引用符のないローカル部には含めて伏せるが、引用符つきでは含めない
- ブラウザの `logger`（console に出るだけで、サーバーに届かない）
- pino を通らない出力（Auth.js の console 出力など）

### トレースとの紐づけ

Pino の `mixin`（`src/lib/logger.ts`）が、スパンの中で出したログに `trace_id` と `span_id` を載せる。Loki のログから Tempo のトレースへ辿るためのもの（本番で追加の Derived fields 設定なしに辿れることを確認済み）。SDK が動いていない環境ではスパンが無いので、何も載らない。

### スポット取得ログ

スポットごとの取得数を Loki で数えるため、`/dashboard` の描画で地点が決まった直後（`src/app/dashboard/page.tsx` の `resolveLocation` の直後）に `logger.info` を 1 行出す（#496）。

- **メッセージ（固定文言）**: `ダッシュボード地点取得`（Loki の `|= "ダッシュボード地点取得"` で拾うため固定）
- **項目**: `prefectureCode` と `portCode` のみ
- **載せないもの**: ユーザー ID、メールアドレス、座標（`latitude`・`longitude`）、地点名や内部 ID
- **対象経路**: `/dashboard` のみ。`/api/scores`・`/api/weather`・`/api/conditions/tide` は画面から呼ばれていないため出さない

## ダッシュボードとアラート

ダッシュボードの JSON とアラートの定義は [kazumadev619-dev/fishing-infra#6](https://github.com/kazumadev619-dev/fishing-infra/issues/6) で管理する。この文書の名前・ラベル・ログ文言に依存する箇所は次のとおり。

| 用途 | 種別 | データソース | 参照する名前・ラベル・文言 |
|---|---|---|---|
| ルートごとの応答時間・件数 | ダッシュボード | Tempo（TraceQL） | `resource.service.name = "fishing-conditions-app"`。API は `span:kind = server`（属性 `http.target`・`http.status_code`）、`/dashboard` の描画は `next.span_type = "AppRender.getBodyResult"` |
| 5xx の割合（5分で 5% 超え） | アラート | Prometheus（Alloy span metrics） | `traces_span_metrics_calls_total`（`service_name="fishing-conditions-app"`、次元 `http.status_code`）。送らないパス（上の「送るものと送らないもの」）は数えない |
| 上流の呼び出し数・所要時間・エラー種別 | ダッシュボード | Prometheus | `fishing_upstream_request_duration_seconds_{bucket,count,sum}`（ラベル `server_address`、`error_type`） |
| 上流のエラー率（10分） | アラート | Prometheus | `fishing_upstream_request_duration_seconds_count`（ラベル `server_address`、`error_type`） |
| キャッシュのヒット率 | ダッシュボード | Prometheus | `fishing_cache_lookups_total`（ラベル `cache_prefix`、`cache_result`） |
| スポットごとの取得数 | ダッシュボード | Loki | `{namespace="fishing"} |= "ダッシュボード地点取得" \| json`（項目 `prefectureCode`、`portCode`） |

## 既知の限界

- SIGTERM で SDK を shutdown しない。Pod が入れ替わるたびに、最後の数秒のスパンと、最大60秒分のメトリクスを落とす（`src/lib/telemetry/sdk.ts` の `ponytail:` コメント）
- クエリを消さない範囲がある（上の「URL のクエリを消す範囲」）

## 本番での確認結果（#496、2026-11-28）

本番環境（Pi クラスタ・Grafana Cloud）で次の A〜E を確認した。ただし C のうち、上流スパンの URL にクエリが残っていないかは、調べた範囲だけの確認で、下の「未確認（継続観察）」に残りがある。

- **A（Alloy の Service 名とポート）**: `k8s-monitoring-alloy`（`monitoring` namespace、ClusterIP）の `otlp-http` 4318 であることを確認済み。`k8s/config.env` の設定と一致
- **B（`fishing` の Pod からの到達性）**: `deploy/fishing-app` から `http://k8s-monitoring-alloy.monitoring.svc.cluster.local:4318/v1/traces` へ POST して HTTP 200 を確認済み
- **C（Grafana Cloud への到達）**:
  - Tempo: `service.name = "fishing-conditions-app"` のトレースと `/dashboard` 描画スパンを確認済み。`/healthz`・`/readyz` は除外済み。直近 6 時間に入っていた上流 `fetch`（`next.span_type = AppRender.fetch`）7 本（OpenWeatherMap 2、tide736 2、Google のログイン 3）では、`http.url`・`next.span_name` に `?` 以降が無かった。この 0 件は、この範囲だけの確認である（Google Geocoding・地点検索・メール確認の URL は、この時間帯に呼ばれておらず、含まれていない）
  - Prometheus: `fishing_upstream_request_duration_seconds_bucket` と `fishing_cache_lookups_total` を確認済み（ラベル `cluster="fishing-pi"`、`job="fishing-conditions-app"`）
  - Loki: `trace_id`・`span_id` 付きのログを確認済み
  - 確認時に気づいた改善点は別 issue で管理する: #504（`/api/auth/[...nextauth]` のトレース除外）、#505（スパン名）、#506（ログの `level`）
- **D（Loki から Tempo への遷移）**: Loki の行の `trace_id` リンクから Tempo のトレースを開けることを確認済み（Derived fields の追加設定不要）
- **E（Pi での性能とメモリ）**: `kubectl -n fishing top pod` で `fishing-app` は CPU 1m・メモリ 100Mi を確認済み

### 未確認（継続観察）

- 上流スパンの URL にクエリ（API キーなど）が残っていないかの、残りの範囲。本番で地点検索を 1 回行い、`maps.googleapis.com`（Google Geocoding、URL に `key=` が付く）のスパンと `/api/locations/search`（`?q=`）のスパンに `?` 以降が無いことを確かめる。メール確認のトークンを含む URL のスパンも同様に確かめる（2026-11-29 に issue #496 で訂正）
- SDK 導入前後での 7 日間のメモリ比較（インフラのダッシュボード `fishing-trends-infra` の「Pod ごとのメモリ」で 7 日分そろってから確認する）
