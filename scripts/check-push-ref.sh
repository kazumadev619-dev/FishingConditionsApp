#!/bin/sh
# pre-push の stdin（<local ref> <local sha> <remote ref> <remote sha>）を読み、
# main・develop への直接 push を止める。反映は PR で行う。
while read -r _ _ remote_ref _; do
  case "$remote_ref" in
    refs/heads/main | refs/heads/develop)
      echo "$remote_ref へは直接 push しない。作業ブランチを push して PR を作る" >&2
      exit 1
      ;;
  esac
done
