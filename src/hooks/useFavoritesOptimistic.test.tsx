import type { SetStateAction } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/lib/logger';
import type { FavoriteLocation, FavoriteRequest } from '@/types/favorites';
import { overlayPending, type PendingFavoriteOps } from './useFavoritesFetch';
import { useFavoritesOptimistic } from './useFavoritesOptimistic';

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

/**
 * サーバは createdAt の新しい順で返す。テストでも同じ並びにするため、
 * 1文字目が若いほど新しくする（W > X > Y > Z の順に新しい）
 */
const fav = (locationId: string): FavoriteLocation => ({
  id: `fav-${locationId}`,
  locationId,
  name: locationId,
  latitude: 0,
  longitude: 0,
  createdAt: new Date(Date.UTC(2026, 0, 1) - locationId.charCodeAt(0) * 1000).toISOString(),
});

/** useState の代わり。関数形・値形のどちらの更新も手元の配列に当てる */
function createStore(initial: FavoriteLocation[]) {
  let state = initial;
  const setFavorites = (action: SetStateAction<FavoriteLocation[]>) => {
    state = typeof action === 'function' ? action(state) : action;
  };
  const pending: PendingFavoriteOps = { adds: new Map(), removes: new Set() };
  return { get: () => state, setFavorites, pending };
}

/**
 * フックを現在の state で1回描画して関数を取り出す。
 * 実アプリでも操作ごとに再描画された最新のクロージャで呼ばれるので、操作の直前に毎回呼ぶ。
 */
type Hook = ReturnType<typeof useFavoritesOptimistic>;
type HookProps = Parameters<typeof useFavoritesOptimistic>[0];

function Probe({ hookProps, onResult }: { hookProps: HookProps; onResult: (r: Hook) => void }) {
  onResult(useFavoritesOptimistic(hookProps));
  return null;
}

function renderHook(store: ReturnType<typeof createStore>, fetchFavorites = async () => {}) {
  let result!: Hook;
  const hookProps: HookProps = {
    favorites: store.get(),
    setFavorites: store.setFavorites,
    fetchFavorites,
    pending: store.pending,
  };
  renderToStaticMarkup(<Probe hookProps={hookProps} onResult={(r) => (result = r)} />);
  return result;
}

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

/** 解決を外から決められる fetch。呼ばれた順に resolve 関数を積む */
function deferredFetch() {
  const pending: Array<(res: Response) => void> = [];
  const fetchMock = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        pending.push(resolve);
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return pending;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useFavoritesOptimistic', () => {
  describe('POST /api/favorites に送る本文（FavoriteRequest のまま）', () => {
    const cases: Array<[string, FavoriteRequest]> = [
      ['locationId', { locationId: 'L1' }],
      ['portId', { portId: 'port-1' }],
      ['座標', { coordinates: { lat: 35.1, lng: 139.2, name: '地点' } }],
    ];

    it.each(cases)('%s で追加すると、その形のまま送る', async (_label, request) => {
      const store = createStore([]);
      const pending = deferredFetch();

      const add = renderHook(store).addFavorite(request);
      pending[0](jsonResponse(200, { success: true, locationId: 'L1' }));
      await add;

      const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
      expect(url).toBe('/api/favorites');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toEqual(request);
    });

    it('座標の追加が失敗しても、ログに name（地点名）は出さない', async () => {
      const store = createStore([]);
      const pending = deferredFetch();

      const add = renderHook(store).addFavorite({
        coordinates: { lat: 35.1, lng: 139.2, name: '地点' },
      });
      pending[0](jsonResponse(500, { error: 'boom' }));
      await expect(add).rejects.toThrow('boom');

      expect(vi.mocked(logger.error).mock.calls[0]?.[0]).toMatchObject({
        coordinates: { lat: 35.1, lng: 139.2 },
      });
      expect(JSON.stringify(vi.mocked(logger.error).mock.calls[0]?.[0])).not.toContain('地点');
    });
  });

  it('件数の上限（422）は、上限に達したと分かる文言で失敗し、一時行を戻す', async () => {
    const store = createStore([]);
    const pending = deferredFetch();

    const add = renderHook(store).addFavorite({ locationId: 'L1' });
    pending[0](jsonResponse(422, { error: 'Favorites limit reached' }));

    await expect(add).rejects.toThrow('お気に入りに登録できる件数の上限に達しています');
    expect(store.get()).toEqual([]);
  });

  it.each(['X', 'Y'])(
    '削除は、地点の locationId（%s）を付けた DELETE を送る（#365）',
    async (id) => {
      const store = createStore([fav('X'), fav('Y')]);
      const pending = deferredFetch();

      const remove = renderHook(store).removeFavorite(id);
      pending[0](jsonResponse(200, { success: true }));
      await remove;

      expect(fetch).toHaveBeenCalledWith(`/api/favorites?locationId=${id}`, { method: 'DELETE' });
    },
  );

  it('削除の失敗は、その後に成功した別の削除を巻き戻さない', async () => {
    const store = createStore([fav('X'), fav('Y'), fav('Z')]);
    const pending = deferredFetch();

    const removeX = renderHook(store).removeFavorite('X');
    const removeY = renderHook(store).removeFavorite('Y');

    pending[1](jsonResponse(200, { success: true }));
    await removeY;
    pending[0](jsonResponse(500, { error: 'boom' }));
    await expect(removeX).rejects.toThrow('boom');

    // X だけが元の位置に戻り、成功した Y の削除は残る
    expect(store.get().map((f) => f.locationId)).toEqual(['X', 'Z']);
  });

  it('削除の失敗で戻す位置は、その間に上の行が消えていても元の並びを保つ', async () => {
    const store = createStore([fav('W'), fav('X'), fav('Y'), fav('Z')]);
    const pending = deferredFetch();

    const removeY = renderHook(store).removeFavorite('Y');
    const removeX = renderHook(store).removeFavorite('X');

    pending[1](jsonResponse(200, { success: true }));
    await removeX;
    pending[0](jsonResponse(500, { error: 'boom' }));
    await expect(removeY).rejects.toThrow('boom');

    expect(store.get().map((f) => f.locationId)).toEqual(['W', 'Y', 'Z']);
  });

  it('削除の失敗で戻すとき、元々後ろにあった行がすべて消えていれば末尾に戻す', async () => {
    const store = createStore([fav('W'), fav('X'), fav('Y')]);
    const pending = deferredFetch();

    const removeX = renderHook(store).removeFavorite('X');
    const removeY = renderHook(store).removeFavorite('Y');

    pending[1](jsonResponse(200, { success: true }));
    await removeY;
    pending[0](jsonResponse(500, { error: 'boom' }));
    await expect(removeX).rejects.toThrow('boom');

    expect(store.get().map((f) => f.locationId)).toEqual(['W', 'X']);
  });

  it('一覧に無い項目の削除が失敗しても、一覧を変えない', async () => {
    const store = createStore([fav('X')]);
    const pending = deferredFetch();

    const removeUnknown = renderHook(store).removeFavorite('unknown');
    pending[0](jsonResponse(500, { error: 'boom' }));
    await expect(removeUnknown).rejects.toThrow('boom');

    expect(store.get()).toEqual([fav('X')]);
  });

  // サーバ障害ではすべての削除が失敗し、先に送った方が先に失敗しやすい
  it.each([[['X', 'Y', 'Z']], [['X', 'Y']]])(
    '下の行→上の行の順に削除し、両方が送った順に失敗しても並びが戻る（%j）',
    async (ids) => {
      const store = createStore(ids.map(fav));
      const pending = deferredFetch();

      const removeY = renderHook(store).removeFavorite('Y');
      const removeX = renderHook(store).removeFavorite('X');

      pending[0](jsonResponse(500, { error: 'boom' }));
      await expect(removeY).rejects.toThrow('boom');
      pending[1](jsonResponse(500, { error: 'boom' }));
      await expect(removeX).rejects.toThrow('boom');

      expect(store.get().map((f) => f.locationId)).toEqual(ids);
    },
  );

  it('削除の失敗時、既に一覧に戻っている項目を二重に足さない', async () => {
    const store = createStore([fav('X'), fav('Y')]);
    const pending = deferredFetch();

    const removeX = renderHook(store).removeFavorite('X');
    // 別の操作の取り直しで、サーバ上にまだある X が一覧に戻ってきた
    store.setFavorites([fav('X'), fav('Y')]);
    pending[0](jsonResponse(500, { error: 'boom' }));
    await expect(removeX).rejects.toThrow('boom');

    expect(store.get().map((f) => f.locationId)).toEqual(['X', 'Y']);
  });

  it('同時に2件追加して一方が失敗しても、もう一方の楽観更新は消えず、id も衝突しない', async () => {
    const store = createStore([fav('X')]);
    const pending = deferredFetch();

    const addA = renderHook(store).addFavorite({ portId: 'port-a' });
    const addB = renderHook(store).addFavorite({ portId: 'port-b' });

    // id は React の key、locationId は FavoriteTab の削除中表示の判定に使われる
    const ids = store.get().map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    const locationIds = store.get().map((f) => f.locationId);
    expect(new Set(locationIds).size).toBe(locationIds.length);

    pending[0](jsonResponse(500, { error: 'boom' }));
    await expect(addA).rejects.toThrow('boom');

    // A の一時行だけが消え、B の一時行と既存の X は残る
    expect(store.get()).toHaveLength(2);
    expect(store.get()[1].locationId).toBe('X');

    pending[1](jsonResponse(200, { success: true, locationId: 'B' }));
    await expect(addB).resolves.toBe('B');
  });

  describe('取り直しで処理中の楽観操作が消えない（#217）', () => {
    /** 取り直しの代わり。useFavoritesFetch と同じく、サーバの一覧に処理中の操作を重ねて置き換える */
    const refetchWith =
      (store: ReturnType<typeof createStore>, server: () => FavoriteLocation[]) => async () => {
        store.setFavorites(overlayPending(server(), store.pending));
      };

    it('2件同時に追加して一方が成功した取り直しでも、処理中のもう一方の一時行は残る', async () => {
      let server = [fav('X')];
      const store = createStore([fav('X')]);
      const refetch = refetchWith(store, () => server);
      const pending = deferredFetch();

      const addA = renderHook(store, refetch).addFavorite({ locationId: 'A' });
      const addB = renderHook(store, refetch).addFavorite({ locationId: 'B' });

      server = [fav('A'), fav('X')];
      pending[0](jsonResponse(200, { success: true, locationId: 'A' }));
      await expect(addA).resolves.toBe('A');

      // 修正前は ['A', 'X'] に置き換わり、B の一時行が消えていた
      expect(store.get().map((f) => f.locationId)).toEqual(['B', 'A', 'X']);
      expect(store.get()[0].id).toMatch(/^temp-/);

      server = [fav('A'), fav('B'), fav('X')];
      pending[1](jsonResponse(200, { success: true, locationId: 'B' }));
      await expect(addB).resolves.toBe('B');

      // B の一時行はサーバの行に置き換わり、一時行は残らない
      expect(store.get()).toEqual(server);
    });

    it('処理中の削除で消した行は、別の追加の取り直しで戻ってこない', async () => {
      let server = [fav('X'), fav('Y')];
      const store = createStore([fav('X'), fav('Y')]);
      const refetch = refetchWith(store, () => server);
      const pending = deferredFetch();

      const removeX = renderHook(store, refetch).removeFavorite('X');
      const addA = renderHook(store, refetch).addFavorite({ locationId: 'A' });

      // X の DELETE はまだ返っていないので、サーバにはまだ X がある
      server = [fav('A'), fav('X'), fav('Y')];
      pending[1](jsonResponse(200, { success: true, locationId: 'A' }));
      await addA;

      expect(store.get().map((f) => f.locationId)).toEqual(['A', 'Y']);

      pending[0](jsonResponse(200, { success: true }));
      await removeX;
      expect(store.pending.removes.size).toBe(0);
    });

    it('失敗した追加・削除は、以後の取り直しに残らない', async () => {
      const server = [fav('X'), fav('Y')];
      const store = createStore([fav('X'), fav('Y')]);
      const refetch = refetchWith(store, () => server);
      const pending = deferredFetch();

      const addA = renderHook(store, refetch).addFavorite({ locationId: 'A' });
      const removeX = renderHook(store, refetch).removeFavorite('X');
      pending[0](jsonResponse(500, { error: 'boom' }));
      await expect(addA).rejects.toThrow('boom');
      pending[1](jsonResponse(500, { error: 'boom' }));
      await expect(removeX).rejects.toThrow('boom');

      await refetch();
      expect(store.get()).toEqual(server);
    });

    it('通信エラーで失敗した追加も、以後の取り直しに残らない', async () => {
      const server = [fav('X')];
      const store = createStore([fav('X')]);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Promise.reject(new TypeError('offline'))),
      );

      await expect(renderHook(store).addFavorite({ locationId: 'A' })).rejects.toThrow('offline');

      await refetchWith(store, () => server)();
      expect(store.get()).toEqual(server);
    });

    it('同じ地点を削除→追加と続けて押し、削除の応答が遅くても、追加の取り直しで行が隠れない', async () => {
      let server = [fav('X'), fav('Y')];
      const store = createStore([fav('X'), fav('Y')]);
      const refetch = refetchWith(store, () => server);
      const pending = deferredFetch();

      const removeX = renderHook(store, refetch).removeFavorite('X');
      const addX = renderHook(store, refetch).addFavorite({ locationId: 'X' });

      // DELETE → POST の順にサーバで処理され、POST の応答が先に返った
      server = [fav('X'), fav('Y')];
      pending[1](jsonResponse(200, { success: true, locationId: 'X' }));
      await expect(addX).resolves.toBe('X');

      expect(store.get().map((f) => f.locationId)).toEqual(['X', 'Y']);

      pending[0](jsonResponse(200, { success: true }));
      await removeX;
    });

    it('追加の応答の本文を読んでいる間に別の取り直しが返っても、一時行は消えない', async () => {
      const store = createStore([fav('X')]);
      const refetch = refetchWith(store, () => [fav('X')]);
      const pending = deferredFetch();

      const addA = renderHook(store, refetch).addFavorite({ locationId: 'A' });
      let resolveBody!: (body: unknown) => void;
      const slowBody = {
        ok: true,
        status: 200,
        json: () => new Promise((resolve) => (resolveBody = resolve)),
      } as unknown as Response;
      pending[0](slowBody);
      await new Promise((resolve) => setTimeout(resolve, 0));

      // 先に始まっていた別の操作の取り直し（サーバにはまだ A が無い）
      await refetch();
      expect(store.get().map((f) => f.locationId)).toEqual(['A', 'X']);

      resolveBody({ success: true, locationId: 'A' });
      await expect(addA).resolves.toBe('A');
    });

    it('港からの追加が成功した取り直しでは、自身の一時行を重ねない（locationId が仮でも）', async () => {
      const server = [fav('A'), fav('X')];
      const store = createStore([fav('X')]);
      const pending = deferredFetch();

      const addA = renderHook(
        store,
        refetchWith(store, () => server),
      ).addFavorite({ portId: 'port-a' });
      pending[0](jsonResponse(200, { success: true, locationId: 'A' }));
      await expect(addA).resolves.toBe('A');

      expect(store.get()).toEqual(server);
    });

    it('409 の取り直しでは、その追加自身の一時行を重ねない', async () => {
      const server = [fav('A'), fav('X')];
      const store = createStore([fav('X')]);
      const pending = deferredFetch();

      const addA = renderHook(
        store,
        refetchWith(store, () => server),
      ).addFavorite({ portId: 'port-a' });
      pending[0](jsonResponse(409, { error: 'dup', locationId: 'A' }));
      await expect(addA).resolves.toBe('A');

      expect(store.get()).toEqual(server);
    });
  });
});
