// 期待値の出どころ: #602（E2E で使う Go の版は、完全なコミットの値で固定する）。
// ブランチ名や短い SHA でも docker build は通ることがあるので、up.sh が何かを作る前に止める。
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function up(lock: string) {
  dir = mkdtempSync(join(tmpdir(), 'e2e-up-'));
  mkdirSync(join(dir, 'scripts/e2e'), { recursive: true });
  mkdirSync(join(dir, 'openapi'));
  cpSync('scripts/e2e/up.sh', join(dir, 'scripts/e2e/up.sh'));
  writeFileSync(join(dir, 'openapi/fishing-api.lock'), lock);
  // 失敗するだけの docker を先に引かせる。検査が消えても、コンテナやイメージを作らない
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin/docker'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  return spawnSync('/bin/bash', [join(dir, 'scripts/e2e/up.sh')], {
    encoding: 'utf8',
    env: { NODE_ENV: 'test', PATH: `${join(dir, 'bin')}:/usr/bin:/bin` },
  });
}

describe('e2e:up の Go の版の検査', () => {
  it.each([
    ['ブランチ名', 'main\n'],
    ['短い SHA', '94ca680\n'],
    ['41 桁', `${'a'.repeat(41)}\n`],
    ['2行', `${'a'.repeat(40)}\n${'b'.repeat(40)}\n`],
    ['空', ''],
  ])('40 桁の SHA 1つでなければ、何も作らずに止まる: %s', (_name, lock) => {
    const result = up(lock);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('40 桁のコミット SHA');
    expect(existsSync(join(dir, '.e2e'))).toBe(false);
  });
});
