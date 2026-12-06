// Fishing-api の OpenAPI 仕様の取得と型の生成（#495）。
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSpec, specUrl } from './openapi/fetch-spec.mjs';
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

// 取得はときどき接続が切れる（fetch failed）。回数は仕様なので数える
describe('仕様の取得は、一時的な失敗ならやり直す（#495）', () => {
  afterEach(() => vi.unstubAllGlobals());

  const stub = (...results: (Response | Error)[]) => {
    const fetchMock = vi.fn<typeof fetch>();
    for (const result of results) {
      if (result instanceof Error) fetchMock.mockRejectedValueOnce(result);
      else fetchMock.mockResolvedValueOnce(result);
    }
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  const failed = () => new TypeError('fetch failed');
  const run = () => fetchSpec('https://example.test/openapi.yaml', 0);

  it('接続の失敗と 5xx のあと、3 回目で取れた中身を返す', async () => {
    const fetchMock = stub(failed(), new Response('', { status: 503 }), new Response('spec'));
    await expect(run()).resolves.toBe('spec');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('3 回とも失敗したら、最後の失敗で終わる', async () => {
    const fetchMock = stub(failed(), failed(), new Error('last'), new Response('spec'));
    await expect(run()).rejects.toThrow('last');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('404 はやり直さない（SHA の誤りは、何度取っても同じ）', async () => {
    const fetchMock = stub(new Response('', { status: 404 }), new Response('spec'));
    await expect(run()).rejects.toThrow('HTTP 404');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('生成物はコミットした仕様と一致する（#495 の完了条件）', () => {
  it('src/lib/api/fishing-api.gen.ts を手で変えたり、生成し直し忘れたりすると落ちる', async () => {
    const generated = await generateTypes(read('openapi/fishing-api.yaml'));
    expect(read('src/lib/api/fishing-api.gen.ts')).toBe(generated);
  });
});
