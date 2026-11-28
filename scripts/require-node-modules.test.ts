import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

// 期待値は Issue #510 の仕様（「やること」1・完了条件）に基づく。
const EXPECTED_MESSAGE =
  'node_modules がありません。この worktree で npm ci を流してください（issue-delivery の手順）';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const guardScriptPath = resolve(repoRoot, 'scripts/require-node-modules.mjs');
const packageJsonPath = resolve(repoRoot, 'package.json');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'require-node-modules-test-'));
  tempDirs.push(dir);
  return dir;
}

function setupFakeWorktree(worktreeDir: string): string {
  const scriptsDir = join(worktreeDir, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  const copiedScript = join(scriptsDir, 'require-node-modules.mjs');
  copyFileSync(guardScriptPath, copiedScript);
  copyFileSync(packageJsonPath, join(worktreeDir, 'package.json'));
  return copiedScript;
}

function createFakeVitest(dir: string): void {
  const vitestDir = join(dir, 'node_modules', 'vitest');
  mkdirSync(vitestDir, { recursive: true });
  writeFileSync(join(vitestDir, 'package.json'), JSON.stringify({ name: 'vitest' }));
}

function cleanEnvForNpm(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('npm_')) {
      delete env[key];
    }
  }
  if (env.PATH) {
    env.PATH = env.PATH.split(delimiter)
      .filter((entry) => !entry.includes(`node_modules${join('/', '.bin')}`))
      .join(delimiter);
  }
  return env;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('scripts/require-node-modules.mjs (#510)', () => {
  it('node_modules に vitest がある worktree では終了コード 0 で通る', () => {
    const wt = createTempDir();
    const script = setupFakeWorktree(wt);
    createFakeVitest(wt);

    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('node_modules が無い worktree では指定メッセージを標準エラー出力に出して終了コード 1 で止まる', () => {
    const wt = createTempDir();
    const script = setupFakeWorktree(wt);

    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });

    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(EXPECTED_MESSAGE);
  });

  it('親ディレクトリに node_modules があっても、自身の worktree に無ければ終了コード 1 で止まる', () => {
    const parentRepo = createTempDir();
    createFakeVitest(parentRepo);
    const nestedWt = join(parentRepo, '.claude', 'worktrees', 'nested');
    const script = setupFakeWorktree(nestedWt);

    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });

    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(EXPECTED_MESSAGE);
  });

  it('自身の node_modules に vitest が無く親にだけある場合も終了コード 1 で止まる', () => {
    const parentRepo = createTempDir();
    createFakeVitest(parentRepo);
    const nestedWt = join(parentRepo, '.claude', 'worktrees', 'partial');
    const script = setupFakeWorktree(nestedWt);
    mkdirSync(join(nestedWt, 'node_modules'), { recursive: true });

    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });

    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(EXPECTED_MESSAGE);
  });

  it('node_modules がシンボリックリンクで vitest を解決できる場合は終了コード 0 で通る', () => {
    const shared = createTempDir();
    createFakeVitest(shared);
    const wt = createTempDir();
    const script = setupFakeWorktree(wt);
    symlinkSync(join(shared, 'node_modules'), join(wt, 'node_modules'), 'dir');

    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('package.json の precheck-code により、node_modules 無しで npm run check-code が指定メッセージで止まる', () => {
    const wt = createTempDir();
    setupFakeWorktree(wt);

    const result = spawnSync('npm', ['run', 'check-code'], {
      cwd: wt,
      env: cleanEnvForNpm(),
      encoding: 'utf8',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(EXPECTED_MESSAGE);
  });

  it('package.json の pretest により、node_modules 無しで npm test が指定メッセージで止まる', () => {
    const wt = createTempDir();
    setupFakeWorktree(wt);

    const result = spawnSync('npm', ['test'], {
      cwd: wt,
      env: cleanEnvForNpm(),
      encoding: 'utf8',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(EXPECTED_MESSAGE);
  });
});
