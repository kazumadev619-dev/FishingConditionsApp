#!/usr/bin/env node
// node_modules が無い worktree で npm run check-code / npm test / git commit を
// 実行したときに、分かりにくいエラー（command not found 等）ではなく npm ci を促す
// メッセージで止めるガードスクリプト（#510）。
// 外部依存を使わず Node.js 組み込みモジュールのみで動作する。
import console from 'node:console';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const MISSING_MESSAGE =
  'node_modules がありません。この worktree で npm ci を流してください（issue-delivery の手順）';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const localNodeModules = resolve(repoRoot, 'node_modules');

function exitWithMissingMessage() {
  console.error(MISSING_MESSAGE);
  process.exit(1);
}

let resolvedVitest;
try {
  resolvedVitest = createRequire(import.meta.url).resolve('vitest/package.json');
} catch (error) {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'MODULE_NOT_FOUND') {
    exitWithMissingMessage();
  }
  throw error;
}

// 親ディレクトリ（例: .claude/worktrees/ の親リポジトリ）の node_modules を拾った場合は、
// この worktree 自身に node_modules が無いとみなして止める。
// シンボリックリンクされた node_modules は realpathSync で実体パスを揃えて許可する。
let realLocalNodeModules;
try {
  realLocalNodeModules = realpathSync(localNodeModules);
} catch (error) {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
    exitWithMissingMessage();
  }
  throw error;
}

const realResolvedVitest = realpathSync(resolvedVitest);
if (!realResolvedVitest.startsWith(`${realLocalNodeModules}${sep}`)) {
  exitWithMissingMessage();
}
