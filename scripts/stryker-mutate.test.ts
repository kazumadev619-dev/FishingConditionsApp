import { describe, expect, it } from 'vitest';
import { strykerArgs } from './stryker-mutate.mjs';

describe('test:mutate の引数', () => {
  it('空白区切りとカンマ区切りを、1つの --mutate にまとめる', () => {
    expect(strykerArgs(['src/a.ts', 'src/b.ts,src/c.ts'])).toEqual([
      'run',
      '--mutate',
      'src/a.ts,src/b.ts,src/c.ts',
    ]);
  });

  it('[ ] を含むパスは、glob で一致する形にする', () => {
    expect(strykerArgs(['src/app/api/auth/[...nextauth]/route.ts'])).toEqual([
      'run',
      '--mutate',
      'src/app/api/auth/?...nextauth?/route.ts',
    ]);
  });

  it('- で始まる引数は StrykerJS にそのまま渡す', () => {
    expect(strykerArgs(['--concurrency=2', 'src/a.ts'])).toEqual([
      'run',
      '--concurrency=2',
      '--mutate',
      'src/a.ts',
    ]);
  });

  it('対象ファイルが無ければ止める', () => {
    expect(() => strykerArgs(['--concurrency=2'])).toThrow('対象ファイルを指定する');
  });
});
