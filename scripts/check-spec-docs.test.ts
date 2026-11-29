// 期待値の出どころ: #509 と ADR-010。
// docs/reference/*.md のうち冒頭が「**状態**: 仕様（正）」の文書について、
// 「対応する実装」のファイル（ディレクトリは前方一致、テストファイルは除外）を変えた PR は、
// 該当文書の更新または PR 本文の「仕様の確認: <文書名>: 変更なし（理由）」が無ければ失敗させる。
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkSpecDocs,
  formatErrorMessages,
  isTestFile,
  loadSpecDocs,
  matchesImplPath,
  parseConfirmedDocs,
  parseSpecDoc,
} from './check-spec-docs.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SCRIPT_PATH = resolve(REPO_ROOT, 'scripts/check-spec-docs.mjs');

const SAMPLE_SPEC_DOCS = [
  {
    docName: 'api-error-handling.md',
    docPath: 'docs/reference/api-error-handling.md',
    implPaths: ['src/lib/api/', 'src/lib/rateLimit.ts', 'src/app/api/'],
  },
  {
    docName: 'observability.md',
    docPath: 'docs/reference/observability.md',
    implPaths: ['src/lib/telemetry/', 'src/lib/api/client.ts', 'k8s/config.env'],
  },
];

describe('parseSpecDoc', () => {
  it('状態が「仕様（正）」の文書から対応する実装パスを抽出し、括弧内の補足は除外する', () => {
    const content = [
      '# 計測（OpenTelemetry）',
      '',
      '> - **状態**: 仕様（正）',
      '> - **対応する実装**: `src/instrumentation.ts`、`src/lib/telemetry/`、`src/lib/api/client.ts`（`ApiClient.request`）、`src/lib/logger.ts` (`mixin`)、`k8s/config.env`',
      '',
      '## 本文',
      '> - **対応する実装**: `src/should-be-ignored.ts`',
    ].join('\n');

    expect(parseSpecDoc('observability.md', content)).toEqual({
      docName: 'observability.md',
      docPath: 'docs/reference/observability.md',
      implPaths: [
        'src/instrumentation.ts',
        'src/lib/telemetry/',
        'src/lib/api/client.ts',
        'src/lib/logger.ts',
        'k8s/config.env',
      ],
    });
  });

  it('入れ子になった括弧付き補足の中のバッククォートも除外する', () => {
    const content = [
      '# サンプル',
      '',
      '> - **状態**: 仕様（正）',
      '> - **対応する実装**: `src/a.ts`（外側（`src/inner.ts`）`src/outer.ts`）、`src/b.ts` (outer (`src/nested.ts`) `src/after.ts`)',
    ].join('\n');

    expect(parseSpecDoc('sample.md', content)?.implPaths).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it.each([
    [
      '説明（参考）の文書',
      '# アーキテクチャ\n\n> - **状態**: 説明（参考）\n> - **対応する実装**: `src/` 全体\n',
    ],
    [
      '説明（参考）の行の後ろに仕様（正）への言及がある文書（scoring-test-cases.md 形式）',
      '# スコア計算のテストケース表\n\n> - **状態**: 説明（参考）。期待値の出どころは [scoring-algorithm.md](./scoring-algorithm.md)（仕様（正））\n> - **対応する実装**: `src/lib/scoring/`\n',
    ],
    [
      '冒頭に状態が無く本文にだけ状態がある文書',
      '# ガイド\n\n## 節\n> - **状態**: 仕様（正）\n> - **対応する実装**: `src/lib/rateLimit.ts`\n',
    ],
  ])('仕様（正）でない文書は対象外（null）になる: %s', (_label, content) => {
    expect(parseSpecDoc('other.md', content)).toBeNull();
  });
});

describe('isTestFile', () => {
  it.each([
    'src/lib/rateLimit.test.ts',
    'src/components/molecules/FishingLocationMap.test.tsx',
    'src/app/api/client-errors/route.falsify.test.ts',
    'src/lib/api/client.spec.ts',
    'src/lib/api/client.spec.tsx',
    'e2e/auth.spec.ts',
    'e2e/fixtures.ts',
    'src/lib/scoring/__tests__/helper.ts',
  ])('テストファイルとして除外する: %s', (filePath) => {
    expect(isTestFile(filePath)).toBe(true);
  });

  it.each([
    'src/lib/rateLimit.ts',
    'src/app/dashboard/error.tsx',
    'src/lib/attestation.ts',
    'src/lib/scoring/latest.ts',
    'k8s/config.env',
  ])('実装ファイルは除外しない: %s', (filePath) => {
    expect(isTestFile(filePath)).toBe(false);
  });
});

describe('matchesImplPath', () => {
  it('ファイルパスは完全一致のみ一致する', () => {
    expect(matchesImplPath('src/lib/rateLimit.ts', 'src/lib/rateLimit.ts')).toBe(true);
    expect(matchesImplPath('./src/lib/rateLimit.ts', 'src/lib/rateLimit.ts')).toBe(true);
    expect(matchesImplPath('src/lib/rateLimitExtra.ts', 'src/lib/rateLimit.ts')).toBe(false);
    expect(matchesImplPath('src/lib/rateLimit.ts.bak', 'src/lib/rateLimit.ts')).toBe(false);
  });

  it('ディレクトリ（末尾 /）は配下を前方一致し、同名接頭辞の別パスには一致しない', () => {
    expect(matchesImplPath('src/lib/api/client.ts', 'src/lib/api/')).toBe(true);
    expect(matchesImplPath('src/lib/api/nested/retry.ts', 'src/lib/api/')).toBe(true);
    expect(matchesImplPath('src/lib/apiErrorUtils.ts', 'src/lib/api/')).toBe(false);
    expect(matchesImplPath('src/lib/api-extra/client.ts', 'src/lib/api/')).toBe(false);
  });
});

describe('parseConfirmedDocs', () => {
  it.each([
    ['全角括弧', '仕様の確認: api-error-handling.md: 変更なし（リファクタのみ）'],
    ['半角括弧', '仕様の確認: api-error-handling.md: 変更なし(ログ文言の誤字修正のみ)'],
    ['箇条書きと全角コロン', '- 仕様の確認：api-error-handling.md：変更なし（内部関数の分割のみ）'],
    [
      'docs/reference/ 付きと CRLF 改行',
      '## 仕様と文書\r\n仕様の確認: docs/reference/api-error-handling.md: 変更なし（型の整理のみ）\r\n',
    ],
    [
      '理由の中に括弧を含む',
      '仕様の確認: api-error-handling.md: 変更なし（内部ヘルパー（parse）の整理のみ）',
    ],
  ])('有効な確認行から文書名を抽出する: %s', (_label, body) => {
    expect(parseConfirmedDocs(body)).toEqual(new Set(['api-error-handling.md']));
  });

  it.each([
    ['空の全角括弧', '仕様の確認: api-error-handling.md: 変更なし（）'],
    ['空白のみの全角括弧', '仕様の確認: api-error-handling.md: 変更なし（　 ）'],
    ['空の半角括弧', '仕様の確認: api-error-handling.md: 変更なし()'],
    ['括弧なし（理由なし）', '仕様の確認: api-error-handling.md: 変更なし'],
    [
      'HTML コメント内のテンプレート例',
      '<!-- 例: 仕様の確認: api-error-handling.md: 変更なし（リファクタのみ） -->',
    ],
    [
      '複数行 HTML コメント内の確認行',
      '<!--\n仕様の確認: api-error-handling.md: 変更なし（リファクタのみ）\n-->',
    ],
    [
      'コードブロック内の説明例',
      '```text\n仕様の確認: api-error-handling.md: 変更なし（リファクタのみ）\n```',
    ],
    ['全角と半角の括弧が不一致', '仕様の確認: api-error-handling.md: 変更なし（リファクタのみ)'],
  ])('無効な確認行やテンプレート例は認めない: %s', (_label, body) => {
    expect(parseConfirmedDocs(body)).toEqual(new Set());
  });
});

describe('checkSpecDocs', () => {
  it('ファイル一致する実装だけを変え、文書更新も確認行も無ければ失敗する', () => {
    const result = checkSpecDocs({
      specDocs: SAMPLE_SPEC_DOCS,
      changedFiles: ['src/lib/rateLimit.ts'],
      prBody: '',
    });

    expect(result.ok).toBe(false);
    expect(result.missing).toEqual([
      {
        docName: 'api-error-handling.md',
        docPath: 'docs/reference/api-error-handling.md',
        matchedFiles: ['src/lib/rateLimit.ts'],
      },
    ]);
    const messages = formatErrorMessages(result.missing);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('::error::');
    expect(messages[0]).toContain('docs/reference/api-error-handling.md');
    expect(messages[0]).toContain('仕様の確認: api-error-handling.md: 変更なし（理由）');
  });

  it('ディレクトリ配下の実装だけを変え、文書更新も確認行も無ければ失敗する', () => {
    const result = checkSpecDocs({
      specDocs: SAMPLE_SPEC_DOCS,
      changedFiles: ['src/lib/telemetry/sdk.ts', 'src/app/api/scores/route.ts'],
      prBody: '',
    });

    expect(result.ok).toBe(false);
    expect(result.missing.map((m) => m.docName)).toEqual([
      'api-error-handling.md',
      'observability.md',
    ]);
  });

  it('テストファイルだけの差分であれば、対応する実装ディレクトリ配下でも通過する', () => {
    const result = checkSpecDocs({
      specDocs: SAMPLE_SPEC_DOCS,
      changedFiles: [
        'src/lib/rateLimit.test.ts',
        'src/lib/api/client.test.ts',
        'src/app/api/scores/route.test.ts',
        'src/lib/telemetry/sdk.spec.ts',
        'e2e/auth.spec.ts',
      ],
      prBody: '',
    });

    expect(result).toEqual({ ok: true, missing: [] });
  });

  it('該当する仕様（正）文書が同じ PR で更新されていれば通過する', () => {
    const result = checkSpecDocs({
      specDocs: SAMPLE_SPEC_DOCS,
      changedFiles: ['src/lib/rateLimit.ts', 'docs/reference/api-error-handling.md'],
      prBody: '',
    });

    expect(result).toEqual({ ok: true, missing: [] });
  });

  it('PR 本文に有効な確認行があれば、文書を更新していなくても通過する', () => {
    const result = checkSpecDocs({
      specDocs: SAMPLE_SPEC_DOCS,
      changedFiles: ['src/lib/rateLimit.ts'],
      prBody:
        '## 仕様と文書\n仕様の確認: api-error-handling.md: 変更なし（変数名のリファクタのみ）',
    });

    expect(result).toEqual({ ok: true, missing: [] });
  });

  it('PR 本文の確認行の理由が空であれば失敗する', () => {
    const result = checkSpecDocs({
      specDocs: SAMPLE_SPEC_DOCS,
      changedFiles: ['src/lib/rateLimit.ts'],
      prBody: '仕様の確認: api-error-handling.md: 変更なし（）',
    });

    expect(result.ok).toBe(false);
    expect(result.missing.map((m) => m.docName)).toEqual(['api-error-handling.md']);
  });

  it('複数文書に該当する場合、片方だけ確認済みなら残りの未確認文書で失敗し、両方満たせば通過する', () => {
    const partial = checkSpecDocs({
      specDocs: SAMPLE_SPEC_DOCS,
      changedFiles: ['src/lib/api/client.ts'],
      prBody: '仕様の確認: api-error-handling.md: 変更なし（リファクタのみ）',
    });
    expect(partial.ok).toBe(false);
    expect(partial.missing.map((m) => m.docName)).toEqual(['observability.md']);

    const both = checkSpecDocs({
      specDocs: SAMPLE_SPEC_DOCS,
      changedFiles: ['src/lib/api/client.ts', 'docs/reference/observability.md'],
      prBody: '仕様の確認: api-error-handling.md: 変更なし（リファクタのみ）',
    });
    expect(both).toEqual({ ok: true, missing: [] });
  });
});

describe('loadSpecDocs', () => {
  const createdDirs: string[] = [];

  afterEach(() => {
    while (createdDirs.length > 0) {
      const dir = createdDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('末尾 / が無い実在ディレクトリは前方一致できるよう末尾 / 付きに正規化する', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'check-spec-docs-'));
    createdDirs.push(tmpDir);
    writeFileSync(
      join(tmpDir, 'dir-without-slash.md'),
      [
        '# サンプル仕様',
        '',
        '> - **状態**: 仕様（正）',
        '> - **対応する実装**: `src/lib/scoring`、`src/lib/rateLimit.ts`、`src/lib/non-existent.ts`',
      ].join('\n'),
      'utf8',
    );

    const docs = loadSpecDocs(tmpDir, REPO_ROOT);
    expect(docs).toEqual([
      {
        docName: 'dir-without-slash.md',
        docPath: 'docs/reference/dir-without-slash.md',
        implPaths: ['src/lib/scoring/', 'src/lib/rateLimit.ts', 'src/lib/non-existent.ts'],
      },
    ]);
  });
});

describe('CLI エントリポイント', () => {
  function runCli(extraEnv: Record<string, string | undefined>) {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.CHANGED_FILES;
    delete env.BASE_SHA;
    delete env.HEAD_SHA;
    delete env.PR_BODY;
    delete env.REPO_ROOT;
    for (const [key, value] of Object.entries(extraEnv)) {
      if (value !== undefined) {
        env[key] = value;
      }
    }
    return spawnSync(process.execPath, [SCRIPT_PATH], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env,
    });
  }

  it('対応する実装だけを変え PR 本文が空なら終了コード 1 で ::error:: と対象文書名を出力する', () => {
    const res = runCli({ CHANGED_FILES: 'src/lib/rateLimit.ts', PR_BODY: '' });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('::error::');
    expect(res.stderr).toContain('api-error-handling.md');
  });

  it('CHANGED_FILES と BASE_SHA がどちらも未設定なら終了コード 2 でエラー終了する', () => {
    const res = runCli({ PR_BODY: '' });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('::error::');
  });

  it('テストファイルだけの差分なら終了コード 0 で通過する', () => {
    const res = runCli({ CHANGED_FILES: 'src/lib/rateLimit.test.ts', PR_BODY: '' });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('仕様（正）文書の確認 OK');
  });
});

describe('実リポジトリの docs/reference/ 読み込み', () => {
  const realDocs = loadSpecDocs(resolve(REPO_ROOT, 'docs/reference'), REPO_ROOT);

  it('仕様（正）の文書を読み込み、説明（参考）の文書は含めない', () => {
    const docNames = realDocs.map((d) => d.docName);
    expect(docNames).toContain('api-error-handling.md');
    expect(docNames).toContain('api-integration.md');
    expect(docNames).toContain('authentication.md');
    expect(docNames).toContain('observability.md');
    expect(docNames).toContain('scoring-algorithm.md');

    expect(docNames).not.toContain('architecture.md');
    expect(docNames).not.toContain('authentication-diagrams.md');
    expect(docNames).not.toContain('google-maps-api.md');
    expect(docNames).not.toContain('scoring-test-cases.md');
  });

  it('observability.md から主要実装パスを読み込み、括弧付き補足（ApiClient.request 等）を混入させない', () => {
    const obs = realDocs.find((d) => d.docName === 'observability.md');
    expect(obs?.implPaths).toContain('src/instrumentation.ts');
    expect(obs?.implPaths).toContain('src/lib/telemetry/');
    expect(obs?.implPaths).toContain('src/lib/api/client.ts');

    expect(obs?.implPaths).not.toContain('ApiClient.request');
    expect(obs?.implPaths).not.toContain('withCache');
    expect(obs?.implPaths).not.toContain('mixin');
  });

  it.each([
    ['src/lib/rateLimit.ts', ['api-error-handling.md']],
    ['src/lib/api/client.ts', ['api-error-handling.md', 'api-integration.md', 'observability.md']],
    ['src/lib/scoring/tideScore.ts', ['scoring-algorithm.md']],
    ['src/auth/providers/credentials.ts', ['authentication.md']],
  ])('実ファイル変更 %s が想定どおりの仕様（正）文書に当たる', (changedFile, expectedDocs) => {
    const result = checkSpecDocs({
      specDocs: realDocs,
      changedFiles: [changedFile],
      prBody: '',
    });
    expect(result.ok).toBe(false);
    expect(result.missing.map((m) => m.docName)).toEqual(expect.arrayContaining(expectedDocs));
  });
});
