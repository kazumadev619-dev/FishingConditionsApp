// Fishing-api の OpenAPI 仕様の取得と型の生成（#495）。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { specUrl } from './openapi/fetch-spec.mjs';
import { generateTypes } from './openapi/gen-types.mjs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('仕様はコミットを固定して取得する（#495）', () => {
  const sha = '0123456789abcdef0123456789abcdef01234567';

  it('40 桁の SHA を指した raw の URL になる', () => {
    expect(specUrl(`${sha}\n`)).toBe(
      `https://raw.githubusercontent.com/kazumadev619-dev/Fishing-api/${sha}/api/openapi.yaml`,
    );
  });

  it.each([
    ['ブランチ名', 'main'],
    ['タグ', 'v1.0.0'],
    ['短い SHA', sha.slice(0, 7)],
    ['41 桁', `${sha}0`],
    ['大文字', sha.toUpperCase()],
    ['2 行', `${sha}\n${sha}`],
    ['空', ''],
  ])('%s は拒む（あとから中身が変わるか、SHA でない）', (_, value) => {
    expect(() => specUrl(value)).toThrow('40 桁');
  });
});

describe('生成物はコミットした仕様と一致する（#495 の完了条件）', () => {
  it('src/lib/api/fishing-api.gen.ts を手で変えたり、生成し直し忘れたりすると落ちる', async () => {
    const generated = await generateTypes(read('openapi/fishing-api.yaml'));
    expect(read('src/lib/api/fishing-api.gen.ts')).toBe(generated);
  });
});
