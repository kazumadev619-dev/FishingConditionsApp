import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// deploy.yml の cosign の取得は、SHA256 を照合してから使う。照合行を消しても、
// 照合値を書き換えても、素通りさせない（#555）。ci.yml の照合ステップも同じ。
const root = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

// `- name: <name>` から次の `- name:` の手前までを返す
function step(workflow: string, name: string): string {
  const start = workflow.indexOf(`- name: ${name}\n`);
  expect(start, `step "${name}" が無い`).toBeGreaterThanOrEqual(0);
  const next = workflow.indexOf('\n      - name:', start + 1);
  return workflow.slice(start, next === -1 ? undefined : next);
}

describe('deploy.yml の cosign', () => {
  const deploy = read('.github/workflows/deploy.yml');
  const install = step(deploy, 'Install cosign');

  it('ダウンロードしたファイルを、同じパスで SHA256 照合してから install する', () => {
    const lines = install.split('\n').map((l) => l.trim());
    const curl = lines.findIndex((l) => /^curl .*-o \/tmp\/cosign$/.test(l));
    const check = lines.indexOf(`echo "\${COSIGN_SHA256}  /tmp/cosign" | sha256sum -c -`);
    const put = lines.findIndex((l) => l.startsWith('sudo install ') && l.includes('/tmp/cosign'));
    expect(curl).toBeGreaterThanOrEqual(0);
    expect(check).toBeGreaterThan(curl);
    expect(put).toBeGreaterThan(check);
  });

  it('COSIGN_SHA256 は 64 桁の 16 進数', () => {
    expect(deploy).toMatch(/^\s+COSIGN_SHA256: [0-9a-f]{64}$/m);
  });
});

describe('ci.yml の Verify deploy.yml tool checksums', () => {
  const verify = step(read('.github/workflows/ci.yml'), 'Verify deploy.yml tool checksums');

  it('deploy.yml の版と SHA256 で取得し、sha256sum -c で照合する', () => {
    // 行の完全一致にする。コメントアウトや `|| true` の追加も落とすため
    const lines = verify.split('\n').map((l) => l.trim());
    expect(lines).toContain('set -euo pipefail');
    expect(
      lines.some((l) => /^curl .*\$\(v COSIGN_VERSION\).*-o \/tmp\/deploy-cosign$/.test(l)),
    ).toBe(true);
    expect(lines).toContain('echo "$(v COSIGN_SHA256)  /tmp/deploy-cosign" | sha256sum -c -');
  });
});
