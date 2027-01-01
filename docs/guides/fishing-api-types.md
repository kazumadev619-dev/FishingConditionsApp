# Fishing-api の型の生成

Go のバックエンド（Fishing-api）の応答の型は、Fishing-api の `api/openapi.yaml` から生成する。仕様の正は Fishing-api 側にある。

| ファイル | 中身 |
|---|---|
| `openapi/fishing-api.lock` | 固定する Fishing-api のコミット（40 桁の SHA）。E2E の DB の表を作る Go の版も、これで決まる（[e2e-env.md](./e2e-env.md)） |
| `openapi/fishing-api.yaml` | そのコミットから取得した仕様。手で書き換えない |
| `src/lib/api/fishing-api.gen.ts` | 仕様から生成した型。手で書き換えない |

## 固定するコミットの上げ方

Fishing-api の main で仕様が変わったら、次の順に行う。

1. `openapi/fishing-api.lock` の SHA を、上げ先のコミットに書き換える。ブランチ名とタグは書けない。
2. 取得と生成をやり直す。

   ```sh
   npm run openapi:fetch
   npm run openapi:gen
   ```

3. `npm run type-check` を流す。`src/lib/api/fishing-api.test-d.ts` が落ちたら、Go の応答の形と Next の型がずれている。どちらがずれているかを Fishing-api の issue に書く。
4. lock、仕様、型の3つをまとめてコミットする。

本番を goose に切り替えるまでは（#538）、`00002` 以降の migration に頼るコードを main に入れない。E2E の DB にはその変更が入るが、本番の DB には入らないため。

## 一致の確認

| 確かめること | 方法 | いつ流れるか |
|---|---|---|
| 型がコミットした仕様と一致する | `scripts/openapi-types.test.ts` | `npm run test`（CI を含む） |
| 仕様が固定したコミットと一致する | `npm run openapi:check`（ネットワークが要る） | CI の Code Quality Check（失敗したら 3 回まで流し直す） |

`openapi:check` は取得と生成をやり直し、差分があれば失敗する。比べる相手は git のインデックス（`git add` した内容。何も add していなければ HEAD と同じ）である。

- 上げる途中は、`git add` してから流す。取得と生成の結果が、まだ add していない内容だと失敗する。
- 仕様と型への、add していない手の変更は、取得と生成で上書きされるので、検出されずに消える。
- git が追跡していない新しいファイルは比べない。

生成物の Biome と oxlint は、先頭のコメントで外している。ESLint は外していない（いまの生成物に違反は無い）。

## 型のテストが確かめる範囲

確かめるのは「Go の応答の `data` が Next の型に代入できる」の向きだけである。Next の型の `Date` は、JSON で送ると文字列になるので、`Jsonified` を通して比べる。必須の項目が消える、型が変わる、といった変化は落ちる。任意の項目（`windGust` など）が仕様から消えても落ちないので、上げるときは生成物の差分も読む。

weather は、`type` が `current` の応答を `Extract` で取り出してから比べる。仕様の `type` がリテラルでなくなると、取り出した型が `never` になる。`never` はどの型にも代入できるので、そのままでは何も検査せずに通る。これを防ぐため、`never` でないことも確かめている（`currentWeatherExists`）。この行が落ちたら、仕様の `discriminator` と `type` の `enum` を確かめる。

## クライアント

`createFishingApiClient()`（`src/lib/api/fishingApiClient.ts`）は、環境変数 `FISHING_API_BASE_URL` を接続先にする。Go への呼び出しは `relayToFishingApi()` を通す（[api-error-handling.md](../reference/api-error-handling.md#fishing-apigoへの中継)）。Route Handler からの呼び出しはまだ無い（#537）。
