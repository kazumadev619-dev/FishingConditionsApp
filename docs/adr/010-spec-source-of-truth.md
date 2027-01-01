# ADR-010: `docs/reference/` を仕様の正にする

**日付:** 2026-11-07
**ステータス:** 採用済み（2026-11-28 に「仕様（正）」の文書を1つ足した。2027-01-01 に値の表の置き場所と、文書に答えが無い動きの扱いを足した。下の「追記」）

## 決定

仕様の正は `docs/reference/` に置く。実装が仕様の文書と違うときは、文書を直さない限り、実装の誤りとして扱う。

- 仕様を変える PR は、同じ PR で、文書とテストの期待値も更新する。
- `docs/reference/` の各文書の冒頭に、`状態`（仕様（正）／説明（参考））、`対応する実装`、`最終確認` を書く。「仕様（正）」は、テストの期待値の出どころになる次の4つで、残りは「説明（参考）」とする。参考の文書は、実装と違うときは実装が優先される。
  - `scoring-algorithm.md`、`authentication.md`、`api-error-handling.md`、`api-integration.md`
- 仕様に触れる変更を含む昇格の前に、別のエージェントが、文書と実装を突き合わせる。
- 文書から実装やテストを生成する仕組みは作らない。

## 理由

### 1. 期待値の出どころが、文書なのに、文書を直す規則がなかった

[ADR-009](./009-testing-quality-policy.md) とポリシーの4節は、テストの期待値を仕様（issue、ADR、`docs/reference/`）から決めると定めている。一方で、実装を変えたら文書も直す、という規則は、`CLAUDE.md`、`docs/README.md`、`docs/guides/`、`issue-delivery` のどこにもなかった。片側だけが決まっていた。

### 2. 実際に、文書が取り残された

[#357](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/357) の精査で、次の食い違いが見つかった。

- 429: #317 が 429 をリトライ対象から外したが、`api-error-handling.md` は 429 をリトライ対象のままだった。
- `/auth/*`: #116 が前方一致を完全一致に変えたが、`authentication.md` は「`/auth/*` 許可」のままだった。
- 天気スコア: 文書と実装は、初版（#51）から一致していなかった。風速・気圧・天候の段階と、潮位差の定義が違う。実装は一度も変わっていない。

どれも、実装を直した PR が文書に触れなかった（または、最初から写し損ねた）ことが原因である。

### 3. 実装を正にしなかった

実装を正にすると、テストの期待値が実装の出力の写しになり、誤っていても Green になる（ポリシー1節）。文書が実装に引きずられて古くなるのは、規則で防ぐ。

### 4. 実装が正しいと分かっているものは、文書を直す

「文書が正」は、文書の中身が正しいことを意味しない。429 と `/auth/*` は、実装に意図を示すコメントがあり、文書が古かっただけなので、文書を直した。天気スコアと潮位差は、実装の閾値が本番で使われてきたので、実装を維持して文書を書き直し、ユーザーが釣りの感覚として妥当かを確認して承認する（[#367](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/367)）。承認した表が、テストの期待値の出どころになる。

## 代替案

### 実装を正にし、文書は説明にする（不採用）

上の3。

### 仕様の表を、機械で読める形（JSON や TS の定数）にして、文書とテストと実装が同じものを参照する（不採用）

文書から実装を生成する作りになり、このリポジトリの規模に比べて重い。ズレは、文書から決めたテストと、昇格前の突合で拾う。

### 文書の更新を CI で強制する（今回は見送り）

文書の変更を、対応する実装の変更と結びつけて検査する方法が、まだ見つかっていない。PR テンプレートのチェックと、人のレビューで運用する。ポリシーの強制を CI に移す [#355](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/355) と同じ扱いにする。

## 結果

- 各文書の冒頭に、状態・対応する実装・最終確認を書く。まだ突き合わせていないので、最終確認は「未確認」で始める。突き合わせは [#370](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/370) で行う。
- PR テンプレート（`.github/pull_request_template.md`）に、「仕様に触れたか／触れたなら文書とテストの期待値を更新したか」のチェックを入れる。
- `github-push-pr` は、PR 本文をテンプレートから作る。`issue-delivery` の昇格の手順に、突合を足す（`.claude/skills/`。当時は `.agents/skills/` の写しにも足す決定だったが、写しはやめた。[ADR-011](./011-remove-codex-factory.md)）。
  - 追記（2026-11-23）: [ADR-013](./013-multi-agent-customizations.md) で、スキルの実体は `.agents/skills/` に移り、`.claude/skills` はそこへのリンクになった。
- `docs/README.md` の `reference/` の説明に、仕様の正であることを書く。
- 429 と `/auth/*` の文書は、[#368](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/368) で直した。天気スコアと潮位差は #367 で扱う。

## 補足: この決定を見直すべきタイミング

- 文書と実装を結びつけて検査する方法が見つかったとき（CI での強制）。
- 「仕様（正）」の文書に、期待値の出どころとして使われない文書が混ざっていると分かったとき。`api-integration.md` は「使用予定 API」の見出しで始まっており、仕様として使えるかを #370 で確かめる。

## 追記: `observability.md` を「仕様（正）」に足す（2026-11-28）

上の「決定」の4文書に、`observability.md`（計測の名前・ラベル・送らないもの）を足す。ダッシュボードとアラート（fishing-infra）がこの名前を使い、名前を変えると、気づかないうちにそれらが値を拾えなくなるため（#283、#496、PR #501）。決定の本文は書き換えない。


## 追記: 文書の更新確認を CI に入れた（2026-12-05）

「代替案: 文書の更新を CI で強制する（今回は見送り）」について、[#509](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/509) で一部を入れた。仕様（正）の文書の「対応する実装」を変えた PR で、同じ PR での文書の更新か、PR 本文の確認行（`仕様の確認: <文書名>: 変更なし（理由）`）を求める（`scripts/check-spec-docs.mjs`、`.github/workflows/ci.yml`、仕組みは `docs/guides/ci-cd.md`）。変更の中身が仕様に当たるかは見ていない。人のレビューの代わりではなく、確認を忘れないための仕組み。決定の本文は書き換えない。

- develop → main の昇格 PR では飛ばす。develop 向けの各 PR で確認済みのため。

## 追記: 文書と実装の突き合わせテストと、`openapi/fishing-api.yaml` の位置づけ（2026-12-19）

[#599](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/599) で、次の3点を書き足す。決定の本文は書き換えない。

- **「見直すべきタイミング」の1つ目に当たる。** `scripts/geocoding-status-docs.test.ts`（[#569](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/569)）は、`docs/reference/api-error-handling.md` の Geocoding の段落を読み、`googleMapsClient.ts` の status の扱いと分類（`ApiErrorType`・`retryable`）、`src/types/google.maps.ts` の `GeocodingStatus` を比べる。「文書と実装を結びつけて検査する方法」が、この範囲では見つかったことになる。#509 と同じく、一部だけを入れたもので、「文書の更新を CI で強制する」全体の代わりにはならない。
- **正の範囲の線引き。** `docs/README.md` は「API の形（Fishing-api）は `openapi/fishing-api.yaml`」と書き、「仕様の正は `docs/reference/`」と並べて、2つ目の正を置いている。次のように分ける。
  - `docs/reference/` の「仕様（正）」の文書: 振る舞いの規則（エラーの分類、スコアの計算、認証の流れ、計測の名前）。
  - `openapi/fishing-api.yaml`: Fishing-api（Go）との HTTP の形（パス、リクエストとレスポンスの型）。実体は Fishing-api の `api/openapi.yaml` で、`openapi/fishing-api.lock` の固定コミットから取得した写し。CI（`npm run openapi:check`）が、写しと生成した型 `src/lib/api/fishing-api.gen.ts` のずれを検出する。
  - 両者が重なる点（エラーの3分類など）は、振る舞いは `docs/reference/` に従い、`openapi/fishing-api.yaml` はそれに合わせる（yaml の description がそう書いている）。
- **型の生成（[#533](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/533)）は、決定の「文書から実装やテストを生成する仕組みは作らない」に反しない。** 生成の入力の `openapi/fishing-api.yaml` は `docs/reference/` の文書ではなく、機械で読むために作られた API の定義だから。

## 追記: 値の表はテストのコードに置く。文書に答えが無い動きの扱い（2027-01-01）

「決定」の「文書から実装やテストを生成する仕組みは作らない」を見直した。残っている理由は「文書から実装を生成する作りになり、規模に比べて重い」だけで、テストについての理由は無かった。見直した結果は次のとおり（#602 の[値の表の決定](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/602#issuecomment-8277141420)と[答えが無い動きの決定](https://github.com/kazumadev619-dev/FishingConditionsApp/issues/602#issuecomment-8277346508)）。決定の本文は書き換えない。

- **値の表の置き場所。** 文書からテストのコードは生成しない。値の表（入力と期待する結果の組）は、実装があるリポジトリのテストのコードだけに置き、文書に写さない。文書には、決まりと理由と境目の数値を書く。
- **期待する結果の出どころ。** 値の表は、人が決めたものとして扱う。出どころは、文書の決まりと、人が確定した値の表の2つになる。
- **文書にもテストにも答えが無い「外から見える動き」。** 次の5つに当たるものは、実装する AI が先に人に聞く。
  1. 潮汐と天気の値（欠けたとき、古いとき、時刻と単位の扱いも含む）
  2. ログイン、持ち主の確認、秘密の値
  3. データを書く、消す
  4. Next と Go の間の API の形
  5. お金や回数の上限がある外部サービスの呼び方
- **5つに当たらないもの。** AI が仮に決めて進め、仮に決めたことの一覧を PR の先頭に載せる。人が見て確定する。
- **別の AI による確認。** 実装した AI とは別の AI が PR のテストを見て、文書にも人が決めたテストにも根拠が無い「期待する結果」を全部拾う。拾ったものに人が答えるまで、その PR は入れない。
- **今ある表とテスト。** [スコア計算のテストケース表](../reference/scoring-test-cases.md)と Next のテストは、Go（Fishing-api）への切り替えが済むまで残し、そのあとで消す。
