import type { SetStateAction } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiFailure } from '@/lib/api/apiRequest';
import { logger } from '@/lib/logger';
import type { FavoriteLocation } from '@/types/favorites';
import { createFavoritesFetcher } from './useFavoritesFetch';

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

const fav = (locationId: string): FavoriteLocation => ({
  id: `fav-${locationId}`,
  locationId,
  name: locationId,
  latitude: 0,
  longitude: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
});

/** useState の代わり。isLoading の遷移を全部残す */
function createFetcher() {
  const state = {
    favorites: [] as FavoriteLocation[],
    error: null as ApiFailure | null,
    loadingHistory: [] as boolean[],
    hasLoaded: false,
  };
  const apply = <T>(prev: T, action: SetStateAction<T>) =>
    typeof action === 'function' ? (action as (p: T) => T)(prev) : action;
  const fetcher = createFavoritesFetcher({
    setFavorites: (a) => {
      state.favorites = apply(state.favorites, a);
    },
    setIsLoading: (a) => {
      state.loadingHistory.push(apply(state.loadingHistory.at(-1) ?? true, a));
    },
    setHasLoaded: (a) => {
      state.hasLoaded = apply(state.hasLoaded, a);
    },
    setError: (a) => {
      state.error = apply(state.error, a);
    },
  });
  return { state, ...fetcher };
}

const ok = (favorites: FavoriteLocation[]) =>
  new Response(JSON.stringify({ favorites }), { status: 200 });

/** 解決を外から決められる fetch。呼ばれた順に resolve 関数を積む */
function deferredFetch() {
  const pending: Array<(res: Response) => void> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve))),
  );
  return pending;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('createFavoritesFetcher（#217）', () => {
  it('取り直しが重なったら、後から返った古い一覧で上書きしない', async () => {
    const { state, fetchFavorites } = createFetcher();
    const pending = deferredFetch();

    const first = fetchFavorites();
    const second = fetchFavorites();
    pending[1](ok([fav('A'), fav('X')]));
    await second;
    pending[0](ok([fav('X')]));
    await first;

    expect(state.favorites.map((f) => f.locationId)).toEqual(['A', 'X']);
  });

  it('古い取り直しの失敗で、新しい一覧を消さない', async () => {
    const { state, fetchFavorites } = createFetcher();
    const pending = deferredFetch();

    const first = fetchFavorites();
    const second = fetchFavorites();
    pending[1](ok([fav('X')]));
    await second;
    pending[0](new Response('{}', { status: 500 }));
    await first;

    expect(state.favorites.map((f) => f.locationId)).toEqual(['X']);
    expect(state.error).toBeNull();
  });

  it('取り直しでは isLoading を立て直さない（一覧がスピナーに置き換わって点滅しない）', async () => {
    const { state, fetchFavorites } = createFetcher();
    const pending = deferredFetch();

    const initial = fetchFavorites();
    pending[0](ok([fav('X')]));
    await initial;
    const refetch = fetchFavorites();
    pending[1](ok([fav('X')]));
    await refetch;

    expect(state.loadingHistory).not.toContain(true);
    expect(state.loadingHistory.at(-1)).toBe(false);
  });

  it('古い取り直しが先に終わっても、最後の取り直しが終わるまで isLoading を下ろさない', async () => {
    const { state, fetchFavorites } = createFetcher();
    const pending = deferredFetch();

    // StrictMode では初回の取得が2本走る
    const first = fetchFavorites();
    const second = fetchFavorites();
    pending[0](ok([]));
    await first;
    // ここで下ろすと、まだ一覧が無いのに「お気に入りはまだありません」が一瞬出る
    expect(state.loadingHistory).toEqual([]);

    pending[1](ok([fav('X')]));
    await second;
    expect(state.loadingHistory).toEqual([false]);
  });

  it('失敗のあと取り直しを始めた時点では、エラー表示を消さない', async () => {
    const { state, fetchFavorites } = createFetcher();
    const pending = deferredFetch();

    const failed = fetchFavorites();
    pending[0](new Response('{}', { status: 401 }));
    await failed;

    // 開始時に消すと、スピナーを出さないので取り直しの間に空の一覧が見える
    const retried = fetchFavorites();
    expect(state.error?.message).toBe('ログインが必要です。');
    pending[1](ok([]));
    await retried;
  });

  it('取り直した一覧に処理中の操作を重ねる', async () => {
    const { state, fetchFavorites, list } = createFetcher();
    const pending = deferredFetch();
    // 古い順に登録される。表示は楽観更新と同じく新しい順
    list.startAdd({ locationId: 'A' }, 'A');
    list.startAdd({ locationId: 'B' }, 'B');
    // POST は通ったが応答がまだ。サーバの一覧に既に載っているので二重にしない
    list.startAdd({ locationId: 'X' }, 'X');
    list.startRemove('Y');

    const p = fetchFavorites();
    pending[0](ok([fav('X'), fav('Y')]));
    await p;

    expect(state.favorites.map((f) => f.locationId)).toEqual(['B', 'A', 'X']);
    expect(state.favorites[2]).toEqual(fav('X'));
  });

  // 期待値の出どころ: docs/reference/api-error-handling.md の「画面の文の選び方」（一度読めたあとの失敗では、前の一覧を残す。401 も同じ）
  it.each<[string, () => Response, string, boolean]>([
    [
      '503',
      () => new Response('{}', { status: 503 }),
      '一時的に利用できません。時間をおいて、もう一度お試しください。',
      true,
    ],
    ['401', () => new Response('{}', { status: 401 }), 'ログインが必要です。', false],
    ['壊れた 200', () => new Response('{}'), 'サーバーで問題が発生しました。', false],
  ])(
    '一覧が出ているときに取り直しが失敗（%s）したら、一覧を残して失敗を出す',
    async (_label, failed, message, canRetry) => {
      const { state, fetchFavorites } = createFetcher();
      const pending = deferredFetch();

      const initial = fetchFavorites();
      pending[0](ok([fav('X')]));
      await initial;
      const refetch = fetchFavorites();
      expect(state.favorites).toEqual([fav('X')]);
      pending[1](failed());
      await refetch;

      expect(state.favorites).toEqual([fav('X')]);
      expect(state.hasLoaded).toBe(true);
      expect(state.error).toMatchObject({ message, canRetry });
    },
  );

  it('失敗のあとの成功でエラー表示を消す', async () => {
    const { state, fetchFavorites } = createFetcher();
    const pending = deferredFetch();

    const failed = fetchFavorites();
    pending[0](new Response('{}', { status: 401 }));
    await failed;
    expect(state.error?.message).toBe('ログインが必要です。');

    const retried = fetchFavorites();
    pending[1](ok([fav('X')]));
    await retried;
    expect(state.error).toBeNull();
    expect(state.favorites).toEqual([fav('X')]);
  });
});

/** 初回の読み込みを1回だけ行い、終わったときの state を返す */
async function load(fetchStub: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(fetchStub));
  const { state, fetchFavorites } = createFetcher();
  await fetchFavorites();
  return state;
}

// 期待値の出どころ: issue #583 の「文の一覧」、ADR-014 の3節（応答の文は画面に出さない）
describe('お気に入りの一覧の失敗は、決めた文と、再試行の要否で渡す (#583)', () => {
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
      'DB につながらない 503',
      async () => Response.json({ error: '応答の文', code: 'DB_UNAVAILABLE' }, { status: 503 }),
      '一時的に利用できません。時間をおいて、もう一度お試しください。',
      true,
    ],
    [
      '500',
      async () => Response.json({ error: '応答の文' }, { status: 500 }),
      'サーバーで問題が発生しました。',
      false,
    ],
    [
      'JSON でない 200',
      async () => new Response('<html>', { status: 200 }),
      'サーバーで問題が発生しました。',
      false,
    ],
  ])('%s', async (_label, fetchStub, message, canRetry) => {
    const state = await load(fetchStub);

    expect(state.error).toMatchObject({ message, canRetry });
    expect(state.hasLoaded).toBe(false);
    expect(state.favorites).toEqual([]);
    expect(state.loadingHistory).toEqual([false]);
  });
});

it('お問い合わせ番号の付いた 503 では、番号も渡す（#583 の 39-2、ADR-014 の2節）', async () => {
  const state = await load(
    async () =>
      new Response(JSON.stringify({ type: 'about:blank', instance: '/errors/a1b2c3d4' }), {
        status: 503,
        headers: { 'Content-Type': 'application/problem+json' },
      }),
  );

  expect(state.error?.reference).toBe('a1b2c3d4');
});

// 期待値の出どころ: #583 のオーナー決定（0件ではなく 500 と同じ失敗。ログを1行残し、値は入れない）
describe('200 でも一覧が配列でないか、行が壊れていれば、500 と同じ失敗にする (#583)', () => {
  it.each([
    '',
    'null',
    '{}',
    '"秘密の釣り場"',
    '{"favorites":null}',
    '{"favorites":{"name":"秘密の釣り場"}}',
    '{"favorites":"秘密の釣り場"}',
    '{"favorites":[null]}',
    '{"favorites":[{}]}',
  ])('本文が %j', async (body) => {
    const state = await load(async () => new Response(body, { status: 200 }));

    expect(state.error).toMatchObject({
      message: 'サーバーで問題が発生しました。',
      canRetry: false,
    });
    expect(state.hasLoaded).toBe(false);
    expect(state.favorites).toEqual([]);
    expect(state.loadingHistory).toEqual([false]);
    const logs = vi.mocked(logger.error).mock.calls;
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain('秘密の釣り場');
  });

  it('0件の一覧は、失敗にしない', async () => {
    const state = await load(async () => ok([]));

    expect(state).toEqual({
      favorites: [],
      error: null,
      loadingHistory: [false],
      hasLoaded: true,
    });
    expect(logger.error).not.toHaveBeenCalled();
  });
});
