/**
 * StrykerJS（Vitest runner）設定。
 *
 * 公式ドキュメント:
 * - Vitest runner: https://stryker-mutator.io/docs/stryker-js/vitest-runner/
 * - Incremental mode: https://stryker-mutator.io/docs/stryker-js/incremental/
 * - Configuration: https://stryker-mutator.io/docs/stryker-js/configuration/
 *
 * @type {import('@stryker-mutator/api/core').PartialStrykerOptions}
 */
const config = {
  // 変更ファイル限定で実行する前提（npm run test:mutate -- src/path/to/file.ts。scripts/stryker-mutate.mjs が引数を整える）
  testRunner: 'vitest',
  vitest: {
    configFile: 'vitest.config.ts',
    // 変更ファイルに関連するテストだけを実行して高速化する
    related: true,
    // runner の既定の threads では TZ の変更が Date に反映されず、JST を前提にするテストが
    // 変異前の試走で落ちる（worker thread は process の TZ を持たない）。npm test（forks）と揃える
    pool: 'forks',
  },
  coverageAnalysis: 'perTest',
  // 前回の結果を reports/stryker-incremental.json に保存し、再実行を高速化する
  incremental: true,
  reporters: ['clear-text', 'progress'],
  // CI は出力を Job Summary に載せる。生き残りが切れないよう、テスト一覧と色を出さない
  clearTextReporter: { reportTests: false, allowColor: false },
  allowConsoleColors: false,
  tempDirName: '.stryker-tmp',
  cleanTempDir: 'always',
  // 型チェックは npm run type-check に任せ、ミューテーション実行を高速に保つ
  checkers: [],
  // 既定で全ファイルを対象にしない（必ず --mutate で変更ファイルを指定する）
  mutate: [],
  // サンドボックスへのコピーから除外するディレクトリ（src/generated はテストが import するため残す）
  ignorePatterns: [
    'e2e/**',
    'k8s/**',
    'docker/**',
    'public/**',
    '.next/**',
    '.worktrees/**',
    '.claude/**',
    'reports/**',
  ],
};

export default config;
