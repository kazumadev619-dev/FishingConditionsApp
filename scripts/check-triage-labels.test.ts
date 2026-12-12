import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkTriageLabels } from './check-triage-labels.mjs';

const table = (...cells: string[]) =>
  [
    '| Label in mattpocock/skills | Label in our tracker | Meaning |',
    '| --- | --- | --- |',
    ...cells.map((cell) => `| \`role\` | ${cell} | x |`),
  ].join('\n');

describe('triage ラベルの表', () => {
  it('実在するラベルは通り、実在しないラベルは落ちる', () => {
    expect(checkTriageLabels(table('`wontfix`'), ['wontfix'])).toEqual([]);
    expect(checkTriageLabels(table('`nope`'), ['wontfix'])).toHaveLength(1);
  });

  it('全行が (not created) でも通り、注記のバッククォートはラベルとみなさない', () => {
    const markdown = table('(not created)', '(not created) `agent:ready` は使わない');
    expect(checkTriageLabels(markdown, [])).toEqual([]);
  });

  it('バッククォートの無いラベルは素通りさせない', () => {
    expect(checkTriageLabels(table('no-such-label'), ['wontfix'])).toHaveLength(1);
  });

  it('表が読めなければ落ちる', () => {
    expect(checkTriageLabels('# Triage Labels', ['wontfix'])).toHaveLength(1);
  });

  it('いまの docs/agents/triage-labels.md は、あるはずのラベルだけで通る', () => {
    const markdown = readFileSync(
      resolve(import.meta.dirname, '../docs/agents/triage-labels.md'),
      'utf8',
    );
    expect(checkTriageLabels(markdown, ['ready-for-human', 'wontfix'])).toEqual([]);
  });
});

describe('CI から呼ぶとき', () => {
  it('gh の出力が遅れて届くパイプでも読める', () => {
    const result = spawnSync(
      'sh',
      [
        '-c',
        "(sleep 0.3; printf 'ready-for-human\\nwontfix\\n') | node scripts/check-triage-labels.mjs",
      ],
      { cwd: resolve(import.meta.dirname, '..'), encoding: 'utf8' },
    );
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
