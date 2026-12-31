import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiFailure } from '@/lib/api/apiRequest';
import { createLocationSearcher, type SearchResult } from './useLocationSearch';

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

/** 1回検索したあと、画面に渡るもの */
async function searchWith(fetchStub: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(fetchStub));
  const shown = {
    results: null as SearchResult[] | null,
    isLoading: null as boolean | null,
    error: null as ApiFailure | null,
  };
  const search = createLocationSearcher({
    setResults: (v) => {
      shown.results = v;
    },
    setIsLoading: (v) => {
      shown.isLoading = v;
    },
    setError: (v) => {
      shown.error = v;
    },
    setAnsweredQuery: () => {},
  });
  await search('東京');
  return shown;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// 期待値の出どころ: issue #583 の「文の一覧」、ADR-014 の3節（応答の文は画面に出さない）
describe('検索の失敗は、決めた文と、再試行の要否で渡す (#583)', () => {
  const TEMPORARY = '一時的に利用できません。時間をおいて、もう一度お試しください。';
  const SERVER = 'サーバーで問題が発生しました。';

  it.each<[string, () => Promise<Response>, string, boolean]>([
    [
      '通信が切れた',
      () => Promise.reject(new TypeError('Failed to fetch')),
      '通信できませんでした。接続を確かめて、もう一度お試しください。',
      true,
    ],
    [
      '401',
      async () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
      'ログインが必要です。',
      false,
    ],
    [
      'このアプリの回数制限の 429',
      async () =>
        Response.json(
          { error: 'Too many requests' },
          { status: 429, headers: { 'Retry-After': '30' } },
        ),
      '回数が多すぎます。30秒後にもう一度お試しください。',
      false,
    ],
    [
      '検索の回数の上限の 502',
      async () =>
        Response.json({ error: '回数の上限の案内', code: 'RATE_LIMITED' }, { status: 502 }),
      TEMPORARY,
      true,
    ],
    ['HTML の 502', async () => new Response('<html>', { status: 502 }), TEMPORARY, true],
    [
      '500',
      async () => Response.json({ error: 'Failed to search locations' }, { status: 500 }),
      SERVER,
      false,
    ],
    ['JSON でない 200', async () => new Response('<html>', { status: 200 }), SERVER, false],
    // 場所の一覧が無い 200 は、0件ではなく 500 と同じ失敗にする（PR #659 のレビュー）
    ['本文が空の 200', async () => new Response(''), SERVER, false],
    ['null の 200', async () => Response.json(null), SERVER, false],
    ['{} の 200', async () => Response.json({}), SERVER, false],
    ['data が null の 200', async () => Response.json({ data: null }), SERVER, false],
    ['data が文字列の 200', async () => Response.json({ data: '東京' }), SERVER, false],
    ['data がオブジェクトの 200', async () => Response.json({ data: {} }), SERVER, false],
  ])('%s', async (_label, fetchStub, message, canRetry) => {
    const shown = await searchWith(fetchStub);

    expect(shown.error).toMatchObject({ message, canRetry });
    expect(shown.results).toEqual([]);
    expect(shown.isLoading).toBe(false);
  });
});
