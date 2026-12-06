# 依存の自動更新（Renovate）

設定は [`renovate.json`](../../renovate.json)。導入の経緯は #165。

## 何を見ているか

| 対象 | 拾い方 |
|------|-------|
| `package.json` | npm manager |
| `.github/workflows/` の `uses:` と `runs-on:` | github-actions manager |
| ワークフローで固定しているツール（kustomize / sops / yq / cloudflared / kubeconform / actionlint） | `customManagers`。`*_VERSION:` の直前の `# renovate:` コメントで取得元を指定する |
| `docker/Dockerfile` のベースイメージ、`docker/docker-compose.yml` のイメージ | dockerfile / docker-compose manager |

`uses:` はコミット SHA で固定し、版はコメントに書く（#529）。Action を足すときも同じ形にする。タグの指す先を差し替えられても、レビューを経ずに実行されるコードが変わらないようにするため。preset `helpers:pinGitHubActionDigests` により、Renovate は SHA とコメントの版を一緒に書き換える。

```yaml
uses: actions/checkout@<コミット SHA> # v7.0.1
```

cloudflared は版を固定している（#529）。Cloudflare は古い版を使えなくすることがあるので、更新の PR は放置しない。k8s 側の cloudflared のイメージは fishing-infra が持つ（fishing-infra#3）。

`ci.yml` の `node-version: [26.x]`（matrix）は対象外。Renovate が Dockerfile のベースイメージを上げても CI の matrix は動かないので、Node のメジャーを上げるときは同じ PR で手で揃える。

`k8s/` のイメージは自前の GHCR イメージだけで、タグは CI が差し込む（`newTag: latest` はプレースホルダ）ので Renovate の対象外になる。

ツールを増やすときは、`*_VERSION:` の直前に同じ形のコメントを付ける。

```yaml
# renovate: datasource=github-releases depName=<owner>/<repo>
FOO_VERSION: v1.2.3
```

タグが `v` 付きでなかったり接頭辞が付いていたりするなら、`extractVersion=` を足す（例: kustomize はタグが `kustomize/v5.8.1`）。

## PR の出方

- 週1回（月曜の4時前、Asia/Tokyo）。公開から3日経っていない版は出さない
- パッチとマイナーは `all non-major dependencies` の1本にまとまり、チェックが通れば自動でマージされる（次の節）
- メジャーとパッケージの置き換えは、**Dependency Dashboard の issue でチェックを入れたものだけ** PR になる。TypeScript 7 のように保留しているものは、チェックを入れなければ PR は作られない
- 脆弱性の修正は OSV のデータで検知し、スケジュールを待たずに PR になる（リポジトリの Dependabot alerts は無効のため）
- Dockerfile の Node は `node:26.13.1-alpine` のように版まで固定している。Node のセキュリティリリースは、月曜の実行と3日の待ちを経て Renovate の PR になる（OSV の即時 PR が Node 本体のベースイメージに効くかは確かめていない）。急ぐときは Dockerfile の4か所を手で上げる
- 同時に開く PR は5本まで。ベースは `develop`
- PR には `dependencies` ラベルと、担当者（`kazumadev619-dev`）が付く（`renovate.json`、#464）
- コミットと PR タイトルは `⬆️ package: Update ...` の形になる（commitlint の規則に合わせてある）

## 自動マージ

パッチとマイナーは、Renovate が PR のブランチのチェックがすべて通ったことを確かめてから、merge commit でマージする（2026-12-05 のオーナー決定）。

| 更新 | マージ |
|------|--------|
| パッチ、マイナー（0.x のマイナーも含む） | 自動 |
| メジャー、パッケージの置き換え | Dashboard で承認して PR を作り、手動 |
| ワークフローで固定しているツール（`custom.regex`） | 手動（SHA256 の書き換えが要る） |
| digest、pin など上記以外の種類 | 手動 |

Action は SHA で固定していても、コメントの版がパッチかマイナーで上がる更新は自動マージになる。版が変わらず SHA だけが変わる更新（digest）は手動。

- 脆弱性の修正でも、パッチかマイナーなら同じく自動マージになる。公開から3日の待ちが無いので、急ぎの版もそのまま `develop` に入る
- `platformAutomerge: false` にしている。GitHub の auto-merge はこのリポジトリでは無効で、有効にしても必須のチェック（`CI Summary`）しか待たない
- マージは Renovate が実行されたときに行うので、チェックが通った直後とは限らない
- まとめた PR は、1つの依存でチェックが落ちると全体が止まる。落ちた PR は手で直すか、原因の依存を外す
- ruleset `main-develop-update-admin-only` は `main` と `develop` の更新を制限している。Renovate アプリ（id 2740）は「PR 経由のマージだけ」の bypass に入っている。外すと自動マージが失敗する。`CI Summary` を必須にするブランチ保護は、この bypass とは別に効く
- 自動マージ先は `develop` だけで、本番に出るのは `main` への昇格のあと。CI は `deploy.yml` を実行しないので、`deploy.yml` の action の更新は昇格後の deploy で初めて動く
- この設定が効くのは、`renovate.json` が `main` に昇格してから（Renovate は設定を既定ブランチから読む）

## ツールの PR は SHA256 も書き換える

Renovate が書き換えるのは `*_VERSION` だけで、隣の `*_SHA256` はそのまま残る。マージする前に、新しい版のリリースが公開しているチェックサムの linux amd64 の値に書き換えること（PR 本文にも注意書きが出る）。

- kustomize / kubeconform / actionlint は `ci.yml` の各インストールのステップで `sha256sum -c` される
- `deploy.yml` の値（kustomize / sops / yq / cloudflared）は main に上がるまで使われないので、`ci.yml` の `Verify deploy.yml tool checksums` が `deploy.yml` から版と SHA256 を読んで照合する。kustomize は `ci.yml` と `deploy.yml` の両方にあり、同じ PR で両方の版が書き換わる。`ci.yml` 側の SHA256 だけ直しても、このステップで落ちる
- yq は、deploy ではランナーに同梱の yq が無いときだけ `YQ_VERSION` を取得する。だから今は書き忘れても deploy は落ちない（同梱が消えた日に落ちる）。照合のステップは常に検知する

## 導入（初回のみ）

Renovate は設定を既定ブランチ（main）から読む。`renovate.json` が main に昇格する前に App を入れると、main 向けのオンボーディング PR が出てしまう。

1. `renovate.json` が main に入ったことを確かめる
2. [Mend Renovate の GitHub App](https://github.com/apps/renovate) をこのリポジトリにインストールする（main に設定があるのでオンボーディング PR は出ない）
3. Dependency Dashboard の issue ができたことを確かめる
4. Docker のイメージ（postgres / redis）が `minimumReleaseAge` で pending のまま止まっていないかを Dashboard で見る。2026-10-25 の初回は、Docker Hub の `releaseTimestamp` が取れず「Pending Status Checks」で止まった（手元の dry-run と同じ）。そのため Docker のイメージだけ `minimumReleaseAgeBehaviour: timestamp-optional` にした。main に入ったあとの次の実行で、postgres 18 と redis 8 が「Pending Approval」に移っていれば直っている
