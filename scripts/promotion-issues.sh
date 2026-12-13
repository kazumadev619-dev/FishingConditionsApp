#!/usr/bin/env bash
# develop → main の昇格に含まれる issue を列挙する（issue-delivery のステップ6）。
#
#   bash scripts/promotion-issues.sh                 昇格対象の issue（先に git fetch origin）
#   bash scripts/promotion-issues.sh <昇格 PR 番号>   GitHub が閉じると認識している issue
set -euo pipefail

if [ $# -ge 1 ]; then
  exec gh pr view "$1" --json closingIssuesReferences --jq '[.closingIssuesReferences[].number] | sort'
fi

# コミット件名の末尾の番号から拾う。マージコミットは PR 番号が混ざるので除く
for n in $(git log --no-merges --format=%s origin/main..origin/develop |
  grep -oE '#[0-9]+$' | tr -d '#' | sort -n -u); do
  gh api "repos/{owner}/{repo}/issues/$n" \
    --jq '"#\(.number)  \(if .pull_request then "PR" else "issue" end)  \(.state)  \(.title)"'
done
