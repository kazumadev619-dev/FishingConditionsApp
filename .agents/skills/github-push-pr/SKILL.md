---
name: github-push-pr
description: GitHubへのPushおよびPR作成を行うスキル。ユーザーが「pushして」「PRを作って」「プッシュしてPR作って」「GitHubにあげて」「PRを出して」などと言った場合、または開発作業が完了してコードを共有・レビューしたいときに必ず使用すること。このプロジェクト専用のコミット形式（絵文字プレフィックス付き）とPRテンプレートに対応している。
---

# GitHub Push & PR 作成スキル

## ステップ1: 変更の確認と整理

**今回の作業のファイルだけを、パスを指定してステージする。** `git add -A` / `git add .` は使わない（無関係な未追跡ファイルが混ざる）。ステージした内容は `git diff --cached --name-only` と `git diff --staged` で確かめる。

## ステップ2: コミットメッセージの作成

形式は `<emoji> <type>: <説明> #<TaskNo>`。type と書式は commit-msg フックの commitlint（`commitlint.config.cts`）が確かめる。タスク番号が分からなければユーザーに確認し、無ければ省略する（推測で付けない）。落ちたら、メッセージをファイルに書き `npx --no-install commitlint < msg.txt` で確かめる。

## ステップ3: ブランチ確認とPush

### 専用ブランチを用意する

`main` や `develop` に直接コミットせず（push は pre-push が止める）、**`develop` を基点に**作業ブランチを作る。名前は `<type>/<short-desc>` か `<type>/#<issue-no>_<description>`。未コミットの変更を持って切り替える前に、基点と衝突しないかを `git diff <develop>..HEAD -- <file>` で確かめる。

## ステップ4: PR作成

ベースは `develop`。タイトルはコミットと同じ形式。本文は `.github/pull_request_template.md` の各節を埋める。

コードを変える PR では、本文の3つの欄を [testing-policy の10節](../../../docs/guides/testing-policy.md#10-pr-本文の3つの欄)に沿って書く。

```bash
gh pr create \
  --base develop \
  --title "<emoji> <type>: <説明> #<TaskNo>" \
  --body-file <埋めた本文> \
  --assignee @me \
  --label <種類> \
  --label <priority:*> \
  --milestone "<issue と同じ名前>"   # priority:* と milestone は、issue に無ければ付けない
```

### ラベル・担当者・マイルストーン

- **Labels**: issue のラベルのうち、種類（`bug`・`enhancement`・`documentation`・`refactor`・`infra`・`security`・`dependencies`）と `priority:*` を写す。`priority:*` は issue に無ければ付けない。issue に種類がなければ、タイトルの種類から決める（fix・hotfix→`bug`、feat・improve・update・style・test→`enhancement`、docs→`documentation`、refactor・delete・move→`refactor`、chore・WIP→付けない、package→`dependencies`）。`agent:*` や `done` などは付けない
- **ci・build を `infra` に対応させない理由**: commitlint の type-enum に `ci`・`build` が無く、この表に載せる type が無いため（#459 の案にあった対応は、PR #460 のレビューで外した）。`infra` は issue のラベルを写すときだけ付く
- **Milestone**: issue と同じ。issue に無ければ付けない
- **Assignees**: `@me`。Reviewers は付けない
- **Development**: `develop` 向けでは空のまま（`Refs` で表す）。main 昇格 PR は `Closes` で埋まる
- **main 昇格 PR**: Assignees だけ
