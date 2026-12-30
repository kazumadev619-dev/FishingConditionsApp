import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiFailure, ApiResult } from '@/lib/api/apiRequest';
import {
  createFavoriteToggler,
  type ToggleFailures,
  useDashboardFavorite,
  visibleFailure,
} from './useDashboardFavorite';

const { addFavorite, removeFavorite, replace } = vi.hoisted(() => ({
  addFavorite: vi.fn(async (): Promise<ApiResult<string>> => ({ kind: 'success', data: 'new-id' })),
  removeFavorite: vi.fn(async () => null),
  replace: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
vi.mock('@/components/providers/favorites-provider', () => ({
  useFavorites: () => ({
    isFavorite: (id: string) => id.startsWith('registered'),
    addFavorite,
    removeFavorite,
    isLoading: false,
    error: null,
  }),
}));

type Location = Parameters<typeof useDashboardFavorite>[0];

function Probe({
  location,
  onHandler,
}: {
  location: Location;
  onHandler: (h: () => Promise<void>) => void;
}) {
  onHandler(useDashboardFavorite(location).handleToggleFavorite);
  return null;
}

async function toggle(location: Location) {
  let handler: (() => Promise<void>) | undefined;
  renderToStaticMarkup(<Probe location={location} onHandler={(h) => (handler = h)} />);
  await handler?.();
}

afterEach(() => vi.clearAllMocks());

describe('useDashboardFavorite の登録', () => {
  it('港の画面は、既存の行があっても港の経路で登録する', async () => {
    await toggle({ id: 'existing', name: '江ノ島', source: { type: 'port', portId: 'port-1' } });

    expect(addFavorite).toHaveBeenCalledWith({ portId: 'port-1' }, '江ノ島');
  });

  it('港以外で既存の行があれば locationId で登録する', async () => {
    const coordinates = { lat: 35, lng: 139, name: '地点' };

    await toggle({ id: 'existing', name: '芝浦', source: { type: 'coordinates', coordinates } });

    expect(addFavorite).toHaveBeenCalledWith({ locationId: 'existing' }, '芝浦');
  });

  it('既存の行が無い座標の画面は、座標で登録する', async () => {
    const coordinates = { lat: 35, lng: 139, name: '地点' };

    await toggle({ name: '地点', source: { type: 'coordinates', coordinates } });

    expect(addFavorite).toHaveBeenCalledWith({ coordinates }, '地点');
  });
});

describe('useDashboardFavorite の登録後と解除', () => {
  // #365。遷移先の形は e2e/favorites.spec.ts と同じ
  it.each<[string, Location, string]>([
    ['港', { source: { type: 'port', portId: 'port-1' } }, 'loc-1'],
    ['既存の行', { id: 'existing', source: undefined }, 'loc-2'],
    [
      '座標',
      { source: { type: 'coordinates', coordinates: { lat: 35, lng: 139, name: '地点' } } },
      'loc-3',
    ],
  ])(
    '%sで登録したら、返った locationId のダッシュボードへ置き換える',
    async (_, location, newId) => {
      addFavorite.mockResolvedValueOnce({ kind: 'success', data: newId });

      await toggle(location);

      expect(replace).toHaveBeenCalledWith(`/dashboard?locationId=${newId}`);
    },
  );

  it.each(['registered-1', 'registered-2'])(
    '登録済み（%s）なら、その地点を削除し、追加も遷移もしない',
    async (id) => {
      await toggle({ id, source: { type: 'port', portId: 'port-1' } });

      expect(removeFavorite).toHaveBeenCalledWith(id);
      expect(addFavorite).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
    },
  );
});

const failure = (message: string, extra: Partial<ApiFailure> = {}): ApiFailure => ({
  message,
  canRetry: false,
  errors: [],
  ...extra,
});

/** 答えを外から返せる追加・削除と、ハートの下に出る文 */
function createHeart() {
  let failures: ToggleFailures = {};
  const toggle = createFavoriteToggler((action) => {
    failures = typeof action === 'function' ? action(failures) : action;
  });
  const adds: Array<(r: ApiResult<string>) => void> = [];
  const removes: Array<(r: ApiFailure | null) => void> = [];
  const showLocation = vi.fn();
  const press = (location: Location, isFavorite: boolean) =>
    toggle(location, {
      isFavorite,
      addFavorite: () => new Promise((resolve) => adds.push(resolve)),
      removeFavorite: () => new Promise((resolve) => removes.push(resolve)),
      showLocation,
    });
  const shown = (location: Location, isFavorite: boolean, isListUnavailable = false) =>
    visibleFailure(failures, location, isFavorite, isListUnavailable)?.message ?? null;
  return { press, shown, adds, removes, showLocation };
}

// 期待値の出どころ: issue #583、ADR-015 の1節（操作の失敗は、押したボタンの近くに必ず出す）
describe('ハートの操作の失敗 (#583)', () => {
  const A: Location = { id: 'A' };
  const B: Location = { id: 'B' };
  const port: Location = { source: { type: 'port', portId: 'port-1' } };
  const spot = (lat: number): Location => ({
    source: { type: 'coordinates', coordinates: { lat, lng: 139, name: '地点' } },
  });

  it.each<[string, Location]>([
    ['既存の場所', A],
    ['港', port],
    ['座標', spot(35)],
  ])('%sの追加が失敗したら文を出し、もう一度押すと消して送り直す', async (_, location) => {
    const { press, shown, adds, showLocation } = createHeart();
    const first = press(location, false);
    adds[0]({ kind: 'failure', failure: failure('通信断') });
    await first;
    expect(shown(location, false)).toBe('通信断');
    expect(showLocation).not.toHaveBeenCalled();

    const second = press(location, false);
    expect(shown(location, false)).toBeNull();
    expect(adds).toHaveLength(2);
    adds[1]({ kind: 'success', data: 'A' });
    await second;
    expect(shown(location, false)).toBeNull();
    expect(showLocation).toHaveBeenCalledWith('A');
  });

  it('削除が失敗したら文を出し、別の操作で消えていれば出さない', async () => {
    const { press, shown, removes } = createHeart();
    const p = press(A, true);
    removes[0](failure('削除できない'));
    await p;

    expect(shown(A, true)).toBe('削除できない');
    expect(shown(A, false)).toBeNull();
  });

  it('追加が失敗しても、別の操作で登録済みになっていれば出さない', async () => {
    const { press, shown, adds } = createHeart();
    const p = press(A, false);
    adds[0]({ kind: 'failure', failure: failure('追加できない') });
    await p;

    expect(shown(A, true)).toBeNull();
  });

  describe('登録済み（409）', () => {
    async function pressRegistered() {
      const heart = createHeart();
      const p = heart.press(port, false);
      heart.adds[0]({ kind: 'failure', failure: failure('登録済み', { locationId: 'A' }) });
      await p;
      return heart;
    }

    it('その場所へ移り、移った先で文を出す', async () => {
      const { shown, showLocation } = await pressRegistered();

      expect(showLocation).toHaveBeenCalledWith('A');
      expect(shown(A, true)).toBe('登録済み');
      expect(shown(port, false)).toBeNull();
    });

    it('一覧を読めず、ハートが未登録に見えるときも、文を出す', async () => {
      const { shown } = await pressRegistered();

      expect(shown(A, false, true)).toBe('登録済み');
    });

    it('一覧から削除して未登録に戻ったら、文を出さない', async () => {
      const { shown } = await pressRegistered();

      expect(shown(A, false)).toBeNull();
    });
  });

  // 「再試行」は今のハートの状態で操作を選ぶ。未登録に見えるときに出すと、削除のつもりが追加になる
  it('削除の失敗は、一覧を読めずハートが未登録に見える間は出さない', async () => {
    const { press, shown, removes } = createHeart();
    const p = press(A, true);
    removes[0](failure('削除できない'));
    await p;

    expect(shown(A, false, true)).toBeNull();
  });

  it('ほかの場所には出さず、ほかの場所の失敗も消さない', async () => {
    const { press, shown, adds } = createHeart();
    const a = press(A, false);
    const b = press(B, false);
    adds[1]({ kind: 'failure', failure: failure('B の失敗') });
    await b;
    expect(shown(A, false)).toBeNull();

    adds[0]({ kind: 'failure', failure: failure('A の失敗') });
    await a;
    expect(shown(A, false)).toBe('A の失敗');
    expect(shown(B, false)).toBe('B の失敗');
  });

  // 仕様: 連打の2回目で、自分の1回目のせいの 409 を出さない（#583）
  it.each<[string, Location]>([
    ['港', port],
    ['座標', spot(35)],
  ])('id の無い場所（%s）は、答えを待つ間の2回目を送らない', async (_, location) => {
    const { press, adds } = createHeart();
    const first = press(location, false);
    await press(location, false);
    expect(adds).toHaveLength(1);
    // 別の場所は待たせない
    void press(spot(36), false);
    expect(adds).toHaveLength(2);
    adds[0]({ kind: 'success', data: 'A' });
    await first;
  });

  it('既存の場所の連打は、答えを待たずに送り、最後に押した操作の失敗だけを出す', async () => {
    const { press, shown, adds, removes } = createHeart();
    const add = press(A, false);
    const remove = press(A, true);
    expect(removes).toHaveLength(1);
    removes[0](failure('削除できない'));
    await remove;
    adds[0]({ kind: 'failure', failure: failure('追加できない') });
    await add;

    expect(shown(A, true)).toBe('削除できない');
    expect(shown(A, false)).toBeNull();
  });
});
