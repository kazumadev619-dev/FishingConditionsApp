import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDashboardFavorite } from './useDashboardFavorite';

const { addFavorite, removeFavorite, replace } = vi.hoisted(() => ({
  addFavorite: vi.fn(async () => 'new-id'),
  removeFavorite: vi.fn(),
  replace: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('@/components/providers/favorites-provider', () => ({
  useFavorites: () => ({
    isFavorite: (id: string) => id.startsWith('registered'),
    addFavorite,
    removeFavorite,
    isLoading: false,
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
    await toggle({ id: 'existing', source: { type: 'port', portId: 'port-1' } });

    expect(addFavorite).toHaveBeenCalledWith({ portId: 'port-1' });
  });

  it('港以外で既存の行があれば locationId で登録する', async () => {
    const coordinates = { lat: 35, lng: 139, name: '地点' };

    await toggle({ id: 'existing', source: { type: 'coordinates', coordinates } });

    expect(addFavorite).toHaveBeenCalledWith({ locationId: 'existing' });
  });

  it('既存の行が無い座標の画面は、座標で登録する', async () => {
    const coordinates = { lat: 35, lng: 139, name: '地点' };

    await toggle({ source: { type: 'coordinates', coordinates } });

    expect(addFavorite).toHaveBeenCalledWith({ coordinates });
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
      addFavorite.mockResolvedValueOnce(newId);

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
