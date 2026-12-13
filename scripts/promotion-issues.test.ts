import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const script = resolve(import.meta.dirname, 'promotion-issues.sh');
const dir = mkdtempSync(join(tmpdir(), 'promotion-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// git の hook 内では GIT_DIR・GIT_INDEX_FILE などが入る。引き継ぐと一時フォルダの操作が本物のリポジトリに効く
const cleanEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key];
  }
  return env;
};

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: cleanEnv(),
  });
const commit = (subject: string) => git('commit', '-q', '--allow-empty', '-m', subject);

describe('昇格に含まれる issue の列挙', () => {
  it('main..develop のマージ以外のコミット件名の末尾の番号を、重複なく小さい順に引く', () => {
    git('init', '-q', '-b', 'work');
    commit('✨ feat: 昇格済み #1');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    commit('🐛 fix: b #20');
    commit('🐛 fix: a #3');
    commit('✅ test: a #3');
    commit('📝 docs: #99 は件名の途中なので拾わない');
    git('checkout', '-q', '-b', 'side');
    commit('📝 docs: 番号なし');
    git('checkout', '-q', 'work');
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #500', 'side');
    git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
    // gh は呼ばれた URL をそのまま出すスタブ
    writeFileSync(join(dir, 'gh'), '#!/bin/sh\necho "$2"\n');
    chmodSync(join(dir, 'gh'), 0o755);

    const out = execFileSync('bash', [script], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...cleanEnv(), PATH: `${dir}:${process.env.PATH}` },
    });

    expect(out.trim().split('\n')).toEqual([
      'repos/{owner}/{repo}/issues/3',
      'repos/{owner}/{repo}/issues/20',
    ]);
  });
});
