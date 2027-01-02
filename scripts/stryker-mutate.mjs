// `npm run test:mutate` と .github/workflows/mutation-report.yml の共通の入口。
// StrykerJS の --mutate はカンマ区切りの glob を1つだけ受ける（2つ目の引数は設定ファイルと読まれる）。
// `-` で始まる引数はそのまま StrykerJS に渡すので、値を持つものは `--concurrency=2` の形で書く。
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export function strykerArgs(argv) {
  const options = argv.filter((arg) => arg.startsWith('-'));
  const files = argv
    .filter((arg) => !arg.startsWith('-'))
    // [...nextauth] の [ ] は glob の文字集合になって一致しないので、任意の1文字に置き換える
    .map((file) => file.replace(/[[\]]/g, '?'));
  if (files.length === 0) {
    throw new Error('対象ファイルを指定する: npm run test:mutate -- <実装ファイル...>');
  }
  return ['run', ...options, '--mutate', files.join(',')];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const core = createRequire(import.meta.url).resolve('@stryker-mutator/core/package.json');
  // shell を通さないので、ファイル名はコマンドとして解釈されない
  const { status } = spawnSync(
    process.execPath,
    [join(dirname(core), 'bin/stryker.js'), ...strykerArgs(process.argv.slice(2))],
    { stdio: 'inherit' },
  );
  process.exitCode = status ?? 1;
}
