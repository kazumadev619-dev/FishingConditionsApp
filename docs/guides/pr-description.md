# PR の説明の形

PR の本文は短くする。図やコードの説明のように長くなるものは、PR の Artifacts に置く。

## 本文

書くのは次の6つ。欄の形は [PR のテンプレート](../../.github/pull_request_template.md)にある。見本は [Fishing-api #115](https://github.com/kazumadev619-dev/Fishing-api/pull/115) の本文（約1,800字）。

- 概要
- 決めてほしいこと
- 変わること
- 見る所（コードの行へのリンク）
- 残っていること
- CI が確かめる3つの欄の要約（[testing-policy の10節](./testing-policy.md#10-pr-本文の3つの欄)）

コードを変えて Artifacts を付けない PR は、変異テストの表を本文に書く。テストや CI のガード、[testing-policy の7節](./testing-policy.md#7-高リスク箇所)の①②④を変えた PR は、Artifacts を付けても、`mutate.py` の出力の KILLED の行を本文に貼る（CI が確認する）。

テンプレートのそのほかの欄（関連Issue、仕様と文書）と、CI が本文に求める行は、これまでどおり書く。

## Artifacts を付ける PR

動きや設計が変わる PR には、次の2つを付ける。文書だけ、依存の更新、小さな直しの PR は、短い本文だけでよい。

| 名前 | 形式 | 中身 |
|---|---|---|
| PR の説明 | HTML 1枚 | 背景 → 要点（図と具体例）→ コードの案内 → 決めてほしいこと → 確認クイズ5問。初学者が読む前提で、日本語で書く |
| テストの記録 | Markdown | テスト名の表と、変異の表の全部 |

「PR の説明」は[ひな型](./pr-description.html)をコピーして、`【 】` の所を埋める。クイズの正解は `qs` の番号（0始まり）で指定する。ひな型に残した例の数（場面、選択肢など）は、内容に合わせて増減する。

## 書く前に

- このリポジトリは公開なので、ページはだれでも読める前提で書く。シークレットの値と、未公開のセキュリティの穴は書かない。別のエージェントに頼むときは、この決まりも伝える。
- 対象のコミットをページのいちばん上に書く。
- 出す前に手元のブラウザで表示し、クイズの正解と、コードの行へのリンクを確かめる。

## 付け方

今の `gh` で足りる（拡張は入れない）。作業用のファイルは `mktemp -d` で作ったフォルダに置く。

```bash
# page.html を $dir に置いてから流す（dir=$(mktemp -d)）。名前は URL エンコードする
name=$(jq -rn --arg n 'PR の説明' '$n|@uri')
# HTML は type が embedded_html、Markdown は generic
# Markdown の「テストの記録」では、名前（テストの記録）、ファイル（.md）、type（generic）の3か所を変える
jq -n --rawfile body "$dir/page.html" '{type: "embedded_html", body: $body}' > "$dir/page.json"
gh api -X PUT "repos/<owner>/<repo>/pulls/<番号>/artifacts/$name" --input "$dir/page.json"
```

- `commit_oid` は付けない。付けると、次のコミットのあと、一覧から外れる。
- コードが変わったら、ページのいちばん上のコミットを直し、同じ名前で上書きする。
- bot 用アカウントで付けられるかは、未確認。

見本のページは次のコマンドで取れる。

```bash
gh api repos/kazumadev619-dev/Fishing-api/pulls/115/artifacts/1 --jq .artifact.body
```
