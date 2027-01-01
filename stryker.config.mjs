/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  // 変更ファイル限定で実行する前提（npm run test:mutate -- src/path/to/file.ts）
  testRunner: 'vitest',
  vitest: {
    // 変更ファイルに関連するテストだけを実行して高速化する
    related: true,
  },
  coverageAnalysis: 'perTest',
  reporters: ['clear-text', 'progress'],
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
  ],
};

export default config;
