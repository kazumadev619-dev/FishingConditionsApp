# 認証機能

> - **状態**: 仕様（正）
> - **対応する実装**: `src/auth/`、`src/proxy.ts`、`src/app/api/auth/[...nextauth]/route.ts`、`src/lib/actions.ts`、`src/lib/rateLimit.ts`、`src/lib/apiErrorUtils.ts`、`src/lib/token.ts`、`src/lib/email.ts`、`src/app/api/auth/verify-email/route.ts`、`src/lib/requestBody.ts`、`src/app/auth/verify-email/page.tsx`、`src/app/auth/verification-error/page.tsx`、`src/components/organisms/AppSidebar.tsx`
> - **最終確認**: 2026-12-24（メール確認で、登録したときのパスワードも確かめるようにした。確認できないときの送り先の例外を書き足した）。2026-12-22（メール確認の POST と、Auth.js の POST の本文の大きさの上限を足した）。2026-12-19（#554 で、Google ログインで毎回アカウントの選択画面を出すようにした）。2026-12-19（#549 で、期限ちょうどのメール確認トークンを無効にそろえた）。2026-12-13（認証の入口の回数制限で、ログインの手順、確認メールの再送、メール確認の POST を実装と突き合わせた）。2026-12-06（#553 で、ログアウトの節を直し、セッションの期限を「ログインから7日、延びない」に変えた）。2026-12-05（#452 で、ログアウトの節を足し、実装と突き合わせた）。2026-12-05（#482 の3で、メール確認の失敗の種類を足し、DB 障害の扱いを直した。#482 の3で、ユーザー登録とログインの DB 障害の表示とログを直した。Google ログインと旧トークンの扱いも反映した）。2026-11-20（2026-11-07 に `/auth/*` の許可を #368 で直した。ログイン・環境変数まわりは #388 で実装と突き合わせて直した）

このプロジェクトでは、`next-auth` (Auth.js) v5 を使用して認証システムを構築しています。

> 📊 **フロー図・シーケンス図**: 認証システムの視覚的な理解には [認証システム フロー図・シーケンス図](./authentication-diagrams.md) を参照してください。

## 概要

- **プロバイダー**:
  - `Credentials` プロバイダー: メールアドレスとパスワードによる認証
  - `Google` プロバイダー: GoogleアカウントでのOAuth認証
- **データベース**: `PostgreSQL` を使用し、ユーザー情報は `users` テーブルに格納されます（Prisma ORM経由）。
- **パスワードハッシュ化**: `bcrypt` を使用してパスワードを安全にハッシュ化し、保存・比較しています。
- **メール検証**: Resend + React Email による検証メール送信（通常登録と、未確認のままログインしたとき）
- **アカウント連携**: メールの一致だけでは連携しない。同じメールの確認済みアカウントがあれば Google ログインを拒否する

## 主要ファイル

### 認証設定（Edge/Node分離アーキテクチャ）

- `src/auth/config.ts`: **共通設定**。session戦略、pages設定など、Edge/Node両方で使用可能な設定のみを定義。
- `src/auth/edge.ts`: **Edge Runtime用**。`authorized`コールバック（アクセス制御）を含む。`proxy.ts`から使用。
- `src/auth/index.ts`: **Node Runtime用**。`Credentials`/`Google`プロバイダーと、`signIn`・`jwt`・`session` コールバックを組み立てる。プロバイダーは `src/auth/providers/`（`credentials.ts` に `authorize`、`google.ts`）、コールバックは `src/auth/callbacks/` にある。
- `src/proxy.ts`: Next.js 16のProxy（旧middleware）。`edge.ts`の`auth`を使用してアクセス制御を実行。

### メール検証関連

- `src/lib/email.ts`: Resendを使用したメール送信ユーティリティ
- `src/lib/token.ts`: トークン生成・検証・削除ロジック（有効期限1時間）
- `src/emails/verification-email.tsx`: React Emailテンプレート
- `src/app/auth/verify-email/page.tsx`: メールのリンクの着地ページ（登録したときのパスワードを入れて、ボタンで確定）
- `src/app/api/auth/verify-email/route.ts`: トークン検証エンドポイント（POST のみ）
- `src/app/auth/verification-success/page.tsx`: 検証成功ページ
- `src/app/auth/verification-error/page.tsx`: 検証失敗ページ

### その他

- `src/app/api/auth/[...nextauth]/route.ts`: `next-auth` が使用するAPIルートです。POST の本文は 4,096 バイトまで受け取り、超えると `next-auth` に渡さずに 413 を返します（[api-error-handling.md](./api-error-handling.md#エラーの分類と扱い)）。値の理由は `src/lib/requestBody.ts` のコメントにあります。
- `src/lib/actions.ts`: ユーザー登録 (`signup`) やログイン (`authenticate`) のためのサーバーアクションを定義しています。
- `src/types/next-auth.d.ts`: Next-Authの型拡張（セッション/JWTトークンにユーザーIDを追加）。

## 認証フロー

### 1. ユーザー登録（通常登録）

1.  ユーザーが登録ページ (`/register`) で情報を入力します。
2.  `signup` サーバーアクションが呼び出されます。
3.  `bcrypt` を使ってパスワードをハッシュ化し、新しいユーザー情報を `users` テーブルに保存します（`email_verified_at` は NULL）。
4.  検証トークンを生成し、Resendでメールを送信します。
5.  ユーザーはメール内のリンクから `/auth/verify-email` を開き、登録したときのパスワードを入れてボタンを押します。登録のときの打ち間違いに、確認の時点で気づけるようにするためです。リンクを開くだけでは確定しません。
6.  `POST /api/auth/verify-email` で、パスワードが合ったときだけ `email_verified_at` が更新されます。

パスワードの上限（128文字）と比べ方（`bcrypt.compare`）は、登録・ログインと同じです。違うとき（保存されたパスワードが無いときを含む）は、トークンを消さずに `/auth/verify-email?token=…&error=password` へ 303 で戻し、同じ画面で入れ直せるようにします。

すでに確認が済んでいる利用者（Google だけで登録した人を含む）のトークンなら、パスワードは確かめず、`email_verified_at` も変えずに、トークンを消して成功ページへ送ります。

更新は、`password_hash` が読んだときのままで、まだ確認が済んでいない行だけに当てます。0件だったときは行を読み直し、確認が済んでいれば（二重の送信）成功ページへ、それ以外（行が消えた、変わった）はトークンを消して `invalid_token` へ送ります。

確認できないときは、303 で `/auth/verification-error?error=…` に送ります。ただし、パスワードが違うときは上のとおり確認の画面に戻し、本文が大きすぎるときは下のとおり 413 を返します。

| `error` | 条件 | 表示 |
|---|---|---|
| `missing_token` | トークンが無い | トークンが見つかりません |
| `invalid_token` | トークンが見つからないか、期限切れ。確認の途中で利用者の行が消えたか変わった | 無効なトークンまたは期限切れ |
| `user_not_found` | トークンのメールアドレスの利用者がいない | ユーザーが見つかりません |
| `unavailable` | データベースの障害（[api-error-handling.md](./api-error-handling.md#db-を使う入口) の判定） | 一時的に利用できません。時間をおいてリンクを開き直してください。 |
| `rate_limited` | 接続元の回数制限（1時間10回）か、ログインと共有する枠を超えた | 試行回数が上限に達しました。時間をおいてリンクを開き直してください。 |
| `server_error` | それ以外の例外（想定外） | サーバーエラー |

`unavailable` では `DB_ERROR`、`server_error` では `error` をログに残します。DB 障害ではリンクはまだ有効なので、期限切れ（`invalid_token`）とは表示しません。トークンの削除だけが失敗したときは、`warn` を残して、結果は変えません。

メールを送れなかったときはトークンを消します。未確認のままパスワードでログインすると、有効なトークンが無ければ確認メールを送り直します。

`signup` はハッシュ化の前に回数を制限します（接続元ごとに1時間10回、`+` 以降を除いたアドレスごとに1時間3回）。接続元は Cloudflare が付ける `CF-Connecting-IP` で数えます。ヘッダが無い要求はひとつにまとめて数えます。Cloudflare を通らない要求ではこのヘッダを信頼できないので、接続元の制限は効きません（到達できるのは同一 LAN の中だけです。`k8s/README.md` を参照）。Redis が使えないときは制限しません。

`POST /api/auth/verify-email` は、トークンの照会の前に、接続元ごとに1時間10回まで数えます（数え方は登録と同じ）。上限を超えると、`warn` を残して `rate_limited` で失敗ページへ送ります（フォームの送信先なので、429 の空の応答にはしません）。パスワードを比べる前には、「2. ログイン」と同じ枠（接続元ごとに15分10回、アドレスごとに15分5回）を取ります。枠はログインと共有し、パスワードが違ったときだけ使います。上限を超えると、`bcrypt` を呼ばず、トークンを残して、同じく `rate_limited` へ送ります。有効なトークンが無いときと、確認が済んでいるときは、この枠を取りません。Redis が使えないときは制限しません。

本文は 4,096 バイトまで受け取ります。超えると、トークンを照会せずに 413 を返します（[api-error-handling.md](./api-error-handling.md#エラーの分類と扱い)）。確認ページのフォームが送る本文は、日本語のパスワード128文字でも 1,232 バイトなので、画面からの送信では起こりません。

作成から7日を超えたパスワード登録の未確認の行と、期限切れ（期限ちょうどを含む）のトークンは、`signup` の中で消します。別に定期処理は無いので、`signup` が呼ばれるまでは残ります。確認の必須化が本番に入る前の行は、未確認でもログインできたので自動では消しません。

`signup` の途中で DB に届かないときは、「ユーザーの作成に失敗しました。時間をおいて再度お試しください。」を返し、`DB_ERROR` を1件残します。古い行の削除で DB 障害が起きた場合も登録を止めます（それ以外の削除の失敗は、ログに残して登録を続けます）。登録のあと確認トークンの作成だけが失敗したときは、`/auth/check-email?sent=0` へ進みます。

### 2. ログイン

1.  ユーザーがログインページ (`/login`) でメールアドレスとパスワードを入力します。
2.  `authenticate` サーバーアクションが呼び出され、内部で `next-auth` の `signIn` 関数を `credentials` プロバイダーで実行します。
3.  `src/auth/providers/credentials.ts` の `authorize` 関数が実行されます。
    0.  パスワードは8文字以上128文字以下です。範囲を外れる入力は `null` を返し、`bcrypt` を呼びません。
    1.  `bcrypt` の前に、接続元とアドレスの枠を取ります（接続元ごとに15分10回、`+` 以降を除いたアドレスごとに15分5回。接続元とアドレスの単位は登録と同じです）。メール確認の POST も同じ枠を使います。枠は数を足す1回の操作で取るので、同時に届いても、`bcrypt` まで届くのは上限の数までです。どちらかが上限を超えたら、取った枠を返して拒みます（接続元の上限で拒んだ要求は、アドレスの枠を使いません）。パスワードが違ったとき（利用者が無いときを含む）だけ枠を返さず、失敗として数えます。正しいログイン、未確認のアカウントへの正しいパスワード、利用者の照会の障害では、取った枠を返すので、枠を使いません。Redis が使えないときは制限しません（枠を返す処理が失敗しても、ログインの結果は変わりません）。上限を超えると `RateLimitedError`（`CredentialsSignin` の一種）を投げ、`authenticate` は「試行回数が上限に達しました。時間をおいて再度お試しください。」を返します。そのあと、提供されたメールアドレスでユーザーをデータベースから検索します。
    2.  ユーザーが存在し、パスワードが `bcrypt.compare` によって一致し、メールが確認済みの場合、ユーザーオブジェクトを返します。
    3.  パスワードが一致してもメールが未確認なら拒否します。有効なトークンが無ければ確認メールを送り直します（アドレスごとに1時間1通、1日3通まで。送る直前に枠を取るので、同時にログインしても1通です）。
    4.  パスワードが一致しない場合（ユーザーが無い場合、入力の形が不正な場合も）は、エラーをスローせず `null` を返します。Auth.js がこれを `CredentialsSignin` にします。ログインの処理は、利用者の有無に関わらず同じ手順にそろえます。利用者の行が無い場合と `password_hash` が無い場合も、ダミーのハッシュで `bcrypt.compare` を1回通します。
4.  認証が成功すると、セッションが作成され、ユーザーはダッシュボード (`/dashboard`) にリダイレクトされます。
5.  `authorize` の中で起きた障害は、Auth.js が `CallbackRouteError` に包んで返します。データベースの障害（[api-error-handling.md](./api-error-handling.md#db-を使う入口) の判定）なら「一時的に利用できません。時間をおいて再度お試しください。」と表示し、`DB_ERROR` をログに残します。それ以外の失敗は「ログイン処理中にエラーが発生しました。」と表示し、`error` を出します。ここでいうログはアプリの pino のログで、これとは別に、Auth.js の既定の logger の console 出力（`[auth][error] CallbackRouteError`）も、DB 障害のときを含めて残ります。パスワードの誤り（「メールアドレスまたはパスワードが正しくありません。」）とは文言を分け、障害を「パスワードが違う」と見せないためです。`AuthError` 以外の例外（成功時の遷移の `NEXT_REDIRECT` など）は、メッセージにせず、そのまま投げます。

### 3. アクセス制御

`src/auth/edge.ts` の `authorized` コールバックでアクセス制御を行っています（Edge Runtime専用）。

**既定は「認証必須」で、公開するパスだけを allowlist に列挙する方式です。** 新しいルートを足すと自動的に保護されるため、書き忘れが穴にならないようにしています。

| 対象 | 未認証でのアクセス |
|---|---|
| `/login`、`/register` | 許可（`PUBLIC_PATHS`） |
| `/auth/check-email`、`/auth/verify-email`、`/auth/verification-success`、`/auth/verification-error` | 許可（`PUBLIC_PATHS`。**完全一致**。メール確認まわりのページ） |
| `/api/auth/*` | 許可（Auth.js 本体） |
| `/healthz`、`/readyz`、`/_next/*` などの静的・メタデータ系 | `proxy.ts` の matcher で除外され、そもそもここへ来ない |
| 上記以外の `/api/*` | **401 `{"error":"Unauthorized"}`** |
| 上記以外のページ | `/login` へリダイレクト |

- `/auth/` は前方一致にしません。前方一致にすると、あとから `src/app/auth/` にページを足したときに、意図せず公開されてしまい、「既定は認証必須なので、書き忘れが穴にならない」という方針が崩れるためです（#116）。
- API だけリダイレクトではなく 401 を返すのは、`fetch` の呼び出し側がログインページの HTML を掴んでしまうのを避けるためです。
- 認証済みのユーザーがログインページ (`/login`)、登録ページ (`/register`)、確認メール送信ページ (`/auth/check-email`)、ルート (`/`) にアクセスすると、ダッシュボード (`/dashboard`) に自動的にリダイレクトされます。ただし、メール確認まわりの3ページ（`/auth/verify-email`、`/auth/verification-success`、`/auth/verification-error`）は転送しません。別のセッションが残っていても、確認を終えて、結果を見られるようにするためです。
- `/api/auth/*` は `proxy.ts` の matcher で除外済みですが、allowlist にも重複して入れています。matcher を変更した拍子にここが 401 を返すと「ログインするためのエンドポイントにログインが必要」になり復旧できなくなるためです。

> **Stage 2 の性能計測について**: 計測対象の `/api/weather`、`/api/scores`、`/api/conditions/tide`、`/api/locations/search` も認証必須です。k6 などの計測クライアントは `/api/auth/csrf` → `/api/auth/callback/credentials` でセッション Cookie を一度取得し、それを使い回してください。

### 4. Google OAuth認証

1. ユーザーがログインページ (`/login`) または登録ページ (`/register`) で「Googleでログイン」ボタンをクリックします。
2. `signIn('google', { callbackUrl: '/dashboard' })` が呼び出され、Google OAuth画面へリダイレクトされます。
   認可の要求には、常に `prompt=select_account` を付けます（Google のプロバイダー設定 `src/auth/providers/google.ts` の1か所）。Google にログイン済みのブラウザでも、毎回アカウントの選択画面が出ます（[#554](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/554)）。
3. ユーザーがアカウントの選択画面で使うアカウントを選び、Googleアカウントで認証します。
   選択画面は本人確認ではありません。端末を使える人なら、画面に出たアカウントをそのまま選べます。
4. `/api/auth/callback/google` へリダイレクトされ、`src/auth/index.ts` の `signIn` コールバックが実行されます。
   Google のプロフィールの `email_verified` が `true` でなければ、ここで拒否します。
5. **連携済みの場合**（Google の `sub` が `identities` にある）:
   - そのままログインする。`sub` に紐づくユーザーとメールのユーザーが違えば拒否する
6. **同じメールの確認済みアカウントがある場合**:
   - 拒否して `/login?error=AccessDenied` に戻し、登録時の方法でのログインを案内する
7. **同じメールの未確認アカウントがある場合**:
   - その行を削除して、別の id で新規ユーザーとして作り直す（お気に入りと設定も消える）
   - 持ち主のものと限らないパスワードとセッションを引き継がないため
8. **新規ユーザーの場合**:
   - Prismaトランザクションで `users`, `identities` を同時作成
   - `password_hash` は `NULL`（パスワード不要）
   - `email_verified_at` に現在時刻を設定（Google検証済み）
9. セッション作成、`/dashboard` へリダイレクト

**拒否と失敗の分け方**（#482）:

- 拒否（`/login?error=AccessDenied`、登録時の方法でのログインを案内）は、拒否と決めた場合だけ: `email_verified` が `true` でない、`sub` のユーザーとメールのユーザーが違う、同じメールの確認済みアカウントがある（7 で削除する前に確認が済んだ場合を含む）
- データベースの障害（[api-error-handling.md](./api-error-handling.md#db-を使う入口) の判定）と想定外の例外は、`/login?error=Configuration`（「ログインに失敗しました。時間をおいて再度お試しください。」）に戻す。障害は `DB_ERROR`、想定外は `Google sign-in error` をログに残す
- ログイン直後の ID の照会（`jwtCallback`）の失敗も同じ画面になる。障害は `DB_ERROR` を残す
- セッションを読むときに、ID が UUID でないトークンはメールで ID を引き直す。データベースの障害ならログアウトさせず、そのリクエストだけ ID が無いものとして扱う

### 5. ログアウト

ダッシュボードのサイドバー下部にある、メールアドレスのメニューの「ログアウト」を押します（`src/components/organisms/AppSidebar.tsx`）。確認の画面はありません。パスワードと Google のどちらでログインしていても、動きは同じです。

- ログアウトすると `/login` に移ります。URL のクエリ（`callbackUrl`）は仕様にしません。
- ログアウトしたら、そのブラウザは未ログインになります。保護されたページと API の扱いは「3. アクセス制御」のとおりです。
- 別のタブは自動では `/login` に移りません。次の操作や読み込みで、未ログインの扱いになります。

制約:

- ログアウトは、そのブラウザのセッション Cookie（`authjs.session-token`。HTTPS では `__Secure-` 付き）を消すだけで、サーバー側の失効はしません。セッションは JWT で、サーバーに発行済みトークンの記録がないためです（`src/auth/config.ts`）。ログアウトの前に写し取られたトークン（盗まれた場合を含む）は、ログアウトのあとも期限（ログインから7日）まで使えます。
- Google からはログアウトしません。消えるのはこのアプリのセッションだけです。Google にログインしたままのブラウザでも、「Googleでログイン」を押すと、毎回アカウントの選択画面が出ます（`prompt=select_account`。「4. Google OAuth認証」）。ただし選択画面は本人確認ではないので、画面に出たアカウントを選べば、パスワードを入力せずに同じアカウントへ戻れます。

セッションの期限は、ログインから7日です。使っても延びないので、7日ごとに再ログインします。Auth.js は JWT でも、セッションを読むたびに期限を延ばしたセッション Cookie を再発行します。ログアウトのあとにその応答が届くと、ログインした状態に戻る（[#553](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/553)）ため、次の応答では再発行を返しません（値のあるセッション Cookie の `Set-Cookie` を除きます）。

- `src/proxy.ts` が通すページと API の応答、ログイン済みの `/login` などへの `/dashboard` のリダイレクト応答
- `GET`・`POST /api/auth/session` の応答（`src/app/api/auth/[...nextauth]/route.ts`。`proxy.ts` を通らない）

読めないトークンを消す `Set-Cookie`（削除）は、これまでどおり返します。ログイン・ログアウト・Google のコールバックは、セッション Cookie を発行・削除するので、変えません。`/api/auth/session` の本文の `expires` は「今から7日」と出ますが、Cookie は延びないので、実際の期限ではありません。

ログアウトの時点で処理中だった要求の応答があとから届いても、そのブラウザは未ログインのままです。

- 制約: ログアウトと並行して処理中だった**ログインの要求**（パスワード、Google）は、新しいセッションを発行するので、ログアウトのあとに届くと、ログインした状態になります。再発行ではなく、利用者が送ったログインの結果なので、この変更では防ぎません。
- 制約: セッションの更新（`useSession().update()`、`POST /api/auth/session` の `data`）の結果は、Cookie に保存されません。いまのコードは使っていません。使い始めるときは、この方式を見直します。
- 制約: セッション Cookie が分割されるほど大きいトークンで、分割の数が変わる応答（約 3.9KB の境目をまたぐとき）は、古い分割の削除だけが返り、新しい値は返りません。その要求でログアウトした状態になります（安全な側に倒れます）。いまの小さいトークンでは起きません。
- 制約: セッション Cookie の中の `id` が空・UUID でない古いトークンは、引き直した `id` が Cookie に保存されません。そのため期限まで、要求のたびに DB で引き直します（`jwtCallback`。[#375](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/375)、[#482](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/482)）。

実装では、`AppSidebar.tsx` が `next-auth/react` の `signOut({ callbackUrl: '/login' })` を呼びます。ただし `redirect` コールバック（`src/auth/config.ts`）が行き先を `/dashboard` に置き換えるため、`/login` へは、未ログインで `/dashboard` を開いたときのアクセス制御で移ります。

## アカウント連携

メールの一致だけでは連携しません。Google は `@gmail.com` と Google Workspace 以外のアドレスの持ち主を保証できず、登録者がメールの持ち主とも限らないためです。

ログイン後の設定画面からの連携はまだありません。それまでは、パスワードのアカウントに Google を追加できません。この変更より前に連携した利用者は、これまでどおり両方でログインできます。

### セキュリティ強化

- ✅ **メール所有確認必須**: 通常登録はメール検証、Google ログインは Google の `email_verified` で確認
- ✅ **確認の明示**: リンクを開くだけでは確定せず、登録したときのパスワードを入れたボタンの POST で確定する
- ✅ **トークン有効期限**: 検証トークンは1時間で失効（期限ちょうども無効）
- ✅ **使用済みトークン削除**: 検証完了後、トークンを自動削除
- ✅ **アカウント乗っ取り防止**: メールの一致による自動連携をしない
- ✅ **Resend使用**: 信頼性の高いメール配信サービス

## データベーススキーマ

### `users`

統合ユーザーテーブル（認証+プロフィール情報）:
- `id`: UUID (主キー)
- `email`: String (ユニーク、正規化済み)
- `password_hash`: String? (NULL許可、OAuth専用ユーザー対応)
- `name`: String?
- `avatar_url`: String?
- `is_sso_user`: Boolean (デフォルト: false、OAuthユーザー識別)
- `email_verified_at`: DateTime? (メール検証完了日時)
- `created_at`: DateTime
- `updated_at`: DateTime

### `identities`

プロバイダー別の認証情報を管理:
- `id`: UUID (主キー)
- `user_id`: UUID (外部キー → users.id)
- `provider`: String (`"google"`)
- `provider_id`: String (GoogleアカウントのユニークID)
- `identity_data`: JSON (email, name, pictureを保存)
- `last_sign_in_at`: DateTime?
- ユニーク制約: `(provider, provider_id)`

### `verification_tokens`

メール検証トークン管理:
- `id`: UUID (主キー)
- `email`: String (検証対象メールアドレス)
- `token`: String (ユニーク、64文字の16進数文字列)
- `expires_at`: DateTime (有効期限、1時間後)
- `created_at`: DateTime
- インデックス: `email`, `expires_at`

## 環境変数

### Google OAuth設定

```bash
# Google Cloud Consoleで取得
AUTH_GOOGLE_ID="your_google_client_id"
AUTH_GOOGLE_SECRET="your_google_client_secret"

# Auth.js基本設定
AUTH_SECRET="npx auth secretで生成"
AUTH_URL="http://localhost:3000"      # 本番環境では実際のURL。Auth.js が読む
NEXTAUTH_URL="http://localhost:3000"  # AUTH_URL が無いときの代わり。確認メールのリンクにも使う（src/lib/email.ts）
```

Auth.js は `AUTH_URL` を優先し、無いときだけ `NEXTAUTH_URL` を読む（`AUTH_URL ?? NEXTAUTH_URL`）。本番では TLS を Cloudflare で終端するので、Auth.js が使う URL が `http://` になる、または両方とも無いと、Cookie の `Secure` と `__Secure-`（セッション）・`__Host-`（CSRF）の接頭辞が外れる（`k8s/config.env`、`k8s/README.md`）。`NEXTAUTH_URL` は確認メールのリンクにも使う（`src/lib/email.ts`）。両方に同じ値を入れる。

### メール検証設定

```bash
# Resend API Key（https://resend.com/ で取得）
RESEND_API_KEY="re_xxxxxxxxxxxxx"

# 送信元メールアドレス（Resendで検証済みドメイン）
EMAIL_FROM="noreply@yourdomain.com"

# 開発時は Resend のテストドメインも使用可能
# EMAIL_FROM="onboarding@resend.dev"
```

### Google Cloud Console設定

**OAuth クライアントは本番用とローカル用で分ける。1つのクライアントに
localhost と本番の両方のリダイレクト URI を登録してはいけない（#144）。**

共用すると次の3つが同時に起きる:

- **設定変更の巻き込み**: 片方の都合でリダイレクト URI や同意画面を触ると、
  もう片方が巻き添えで壊れる
- **露出面の拡大**: ローカルの `.env.local` が漏れると本番の認証情報も同時に漏れる
- **ローテーション不能**: ローカル用にシークレットを再発行すると本番が即死するため、
  怖くて回せない状態が固定化する

1. **OAuth 2.0クライアントを2つ作成**:
   - [Google Cloud Console](https://console.cloud.google.com/) にアクセス
   - 「APIとサービス」→「認証情報」→「認証情報を作成」→「OAuth 2.0 クライアントID」

2. **承認済みリダイレクトURI**（クライアントごとに1つだけ）:

   | クライアント | リダイレクト URI | 認証情報の置き場所 |
   | --- | --- | --- |
   | ローカル用 | `http://localhost:3000/api/auth/callback/google` | `.env.local` |
   | 本番用 | `https://fishing.kazuma-lab.com/api/auth/callback/google` | `k8s/secret.enc.yaml`（SOPS） |

   「承認済みの JavaScript 生成元」は**不要**。Auth.js は認可コードフロー
   （サーバー側リダイレクト）なので、ブラウザから直接トークンを取らない。

3. **スコープ**: `email`, `profile`（デフォルト）

4. **クライアントを差し替えても既存ユーザーは維持される**。
   `identities.provider_id` に入る Google の `sub` は Google アカウント単位で
   一意であり、OAuth クライアントを跨いでも変わらない。ただし差し替え後は
   必ず既存アカウントでログインし、`users` の行が増えていないことを確認すること。

#### `redirect_uri_mismatch` が出たときの切り分け

`GET /api/auth/providers` は**未認証でも 200 を返す**。ここに出る
`callbackUrl` と、エラー画面の `redirect_uri=` を突き合わせれば、
アプリ側の設定ミスかコンソール側の登録漏れかが即座に判定できる。

```bash
curl -s https://fishing.kazuma-lab.com/api/auth/providers | jq '.google.callbackUrl'
# => "https://fishing.kazuma-lab.com/api/auth/callback/google"
```

一致していればアプリ側は正しく、コンソールに URI が登録されていない。

## フロントエンドでの利用

- **`AuthProvider`**: `src/components/providers/auth-provider.tsx` で `SessionProvider` をラップし、ダッシュボード（`src/app/dashboard/layout.tsx`）の中でセッション情報を提供します。
- **`useSession`**: クライアントコンポーネントでセッション情報を取得するために使用します。
- **`auth()`**: サーバーコンポーネントやサーバーアクションでセッション情報を取得するために使用します。
- **`signIn` / `signOut`**: ログイン・ログアウト処理を実行するために使用します。

### Google OAuth ログイン実装例

```typescript
'use client';
import { signIn } from 'next-auth/react';

const handleGoogleSignIn = async () => {
  try {
    // prompt=select_account は src/auth/providers/google.ts が付ける
    await signIn('google', { callbackUrl: '/dashboard' });
  } catch (error) {
    console.error('Google sign-in error:', error);
    // エラーハンドリング
  }
};
```
