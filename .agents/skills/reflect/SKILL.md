---
name: reflect
description: タスク完了後や複数 PR の振り返りで、会話ログ・PR レビュー指摘・詰まった箇所から「次のエージェントの判断を変える学び」を抽出し、スキルやガイドの改善案を作るときに使う。振り返り、reflect、セッションの学びをスキルに反映したい、改善提案、といった場面。
---

# reflect

> **参考元:** pstack（MIT License, Copyright (c) 2026 Lauren Tan）[`reflect`](https://github.com/cursor/plugins/tree/main/pstack/skills/reflect)

セッションや直近の開発で得た知見を、スキル・ガイド・仕組みへ還元するための振り返り手順。**思いつきや1回限りの事象をプロンプトに積み上げて肥大化させない**ことが目的。

## 守ること

- **承認なしで `.agents/skills/` や `AGENTS.md` を直接書き換えない。** 分類と変更案を提示し、オーナーの承認を得てから反映する（必要なら Issue に提案を残して止める）
- **シークレットの値を読まない・転記しない。** ログに秘密情報が混ざっていても出力に含めない（`.agents/hooks/secret_guard.py` の対象と同じ）
- **会話ログは全文を読まない。** ログにはコマンドの出力がそのまま入る。利用者の発言と、終了コードが 0 でない出力に絞り、鍵の形の文字列（`sk-…`、`ghp_…`、`github_pat_…`、`AKIA…`、`AIza…`、JWT、`Bearer …`、PEM の行、パスワード入りの接続 URL など）は伏せ字にする。絞り込みと伏せ字は、読み出すコマンドの中で済ませ（jq や `python3 -I` の1回の処理など）、生の行をツール出力に出さない。その場で除けないなら読まない
- **重複を書かない。** 既存のスキルや `docs/guides/` に同じ趣旨の記述がある場合は、新規追記ではなく既存箇所の整理・統合を提案する

## 手順

### 1. 素材を集める

振り返る範囲に応じて、一次情報だけを読む（推測で補わない）。

- **会話ログ（セッション直後の振り返り）**。絞り方は「守ること」に従う:
  - Antigravity: `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`（`truncated_fields` がある行だけ、同じ場所の `transcript_full.jsonl`）。利用者の発言は `type` が `USER_INPUT` の行、失敗は `type` が `ERROR_MESSAGE` の行と、`content` の `exited with code <0 以外>`
    - issue 番号から会話を探す（ファイル名だけが出る）: `grep -lE '(issues/|#)<番号>([^0-9]|$)' ~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl`
  - Claude Code / Orca: `~/.claude/projects/<作業ディレクトリの英数字以外を - にした名前>/<session-id>.jsonl`。利用者の発言は `type` が `user` の行のうち `tool_result` でないもの（`isMeta` が true の行も除く）、失敗は `tool_result` の `is_error` が true のもの
    - issue 番号から探す: `grep -lE '(issues/|#)<番号>([^0-9]|$)' ~/.claude/projects/*FishingConditionsApp*/*.jsonl`。PR との対応は `type` が `pr-link` の行の `prNumber`
- **GitHub の記録（複数 PR の振り返り）**:
  - 対象の PR を決め（例: `gh pr list --state merged --limit <件数>`）、1 本ずつ `gh pr view <n> --json body,comments,commits` を読む（主な集め方）
  - 指摘は PR の会話のコメントと本文の追記にある。行ごとのレビューコメントはほぼ使われていない
  - `pr-verifier` / `test-review` の結果は GitHub に自動では残らない。本文やコメントに書き写された分と、会話ログから読む
  - 途中で前提がズレていた Issue のコメント（`issue-delivery` ステップ0 の記録）

### 2. 「今後の判断を変える学び」だけを絞る

候補ごとに次の 3 問を通し、すべて Yes でなければ採らない（3 問目だけは Backlog に回る道がある）。

1. **再現性があるか**: 別のタスクや別のエージェントでも再び踏みうるか（1回限りのタイポや一時障害ではないか）
2. **行動が変わるか**: これを先に知っていたら、手順・コマンド・確認先が具体的に変わるか
3. **いまの文書に無いか**: `AGENTS.md`、`.agents/skills/`、`docs/guides/`、`docs/adr/` に既に書いてあることの言い換えではないか。書いてあるのに繰り返しているなら、Rejected にせず Backlog へ回す

**繰り返し**は、同じミスが 2 回以上起きた、または 2 本以上の PR に出た場合を指す。

### 3. 3 つに仕分ける

すべての候補を次の 3 区分に分ける。

| 区分 | 意味 | 次のアクション |
|---|---|---|
| **Accepted** | 既存のスキルやガイドに反映する価値がある | 対象ファイルと最小限の編集案を提示し、承認後に反映する |
| **Rejected** | 採らない（一般化できない、既存と重複、コストに見合わない） | 採らない理由を 1 行で残し、同じ提案の再発を防ぐ |
| **Backlog** | 文章の注意書きではなく、**環境・構造・型・lint・hook・CI・テストで物理強制すべき**もの。文書にあるのに繰り返している（手順 2 の「繰り返し」の基準）ものもここ | [`correct`](../correct/SKILL.md) スキルに渡す候補として起票・記録する |

ルール文を増やす前に、まず **Backlog（機械強制）へ逃がせないか** を必ず疑う。「根拠」の列には、PR・コメント・Issue のリンク（会話ログなら会話の ID）を書く。

## 出力の形（固定）

```markdown
## 振り返り対象
- 期間 / セッション / PR・Issue: <対象>

## Accepted（スキル・文書への反映案）
| # | 対象ファイル | 学び（何が起きたか） | 変更案（どの判断を変えるか） | 根拠 |
|---|---|---|---|---|

## Backlog（仕組み・ガード化すべき候補 → `correct` へ）
| # | ミスのクラス（何が許されていたか） | 想定する強制手段（環境 / 構造 / 型 / lint / hook / CI / テスト） | 優先度 | 根拠 |
|---|---|---|---|---|

## Rejected（採用しない案）
| # | 候補 | 見送る理由 | 根拠 |
|---|---|---|---|
```
