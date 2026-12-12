import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cache } from '@/lib/cache/client';
import prisma from '@/lib/prisma';
import { GET } from './handlers/getFavorites';
import { MAX_FAVORITES_PER_USER } from './limits';
import { POST } from './route';

const userId = '11111111-1111-4111-8111-111111111111';

vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: userId } }) }));
vi.mock('@/lib/cache/client', () => ({ cache: { increment: vi.fn() } }));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/lib/prisma', () => ({
  default: {
    locations: {
      createMany: vi.fn(),
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    user_favorites: { count: vi.fn(), create: vi.fn(), findMany: vi.fn() },
  },
}));

const post = () =>
  POST(
    new NextRequest('https://app.test/api/favorites', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ coordinates: { lat: 35.6, lng: 139.7, name: '地点' } }),
    }),
  );

afterEach(() => vi.resetAllMocks());

describe('POST /api/favorites の回数制限', () => {
  it('上限を超えたら 429 を返し、locations に行を作らない', async () => {
    vi.mocked(cache.increment).mockResolvedValue(61);

    const response = await post();

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toEqual({ error: 'Too many requests' });
    expect(prisma.locations.createMany).not.toHaveBeenCalled();
    expect(prisma.user_favorites.create).not.toHaveBeenCalled();
  });

  it('上限ちょうどの回数までは通す', async () => {
    vi.mocked(cache.increment).mockResolvedValue(60);
    vi.mocked(prisma.user_favorites.count).mockResolvedValue(0);
    vi.mocked(prisma.locations.findUniqueOrThrow).mockResolvedValue({ id: 'l' } as never);

    expect((await post()).status).toBe(200);
  });
});

describe('POST /api/favorites の件数の上限', () => {
  it('件数が上限に達した利用者の登録は 422 で拒み、locations に行を作らない', async () => {
    vi.mocked(cache.increment).mockResolvedValue(1);
    vi.mocked(prisma.user_favorites.count).mockResolvedValue(MAX_FAVORITES_PER_USER);

    const response = await post();

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({ error: 'Favorites limit reached' });
    expect(prisma.user_favorites.count).toHaveBeenCalledWith({ where: { user_id: userId } });
    expect(prisma.locations.createMany).not.toHaveBeenCalled();
    expect(prisma.user_favorites.create).not.toHaveBeenCalled();
  });

  it('上限の1件手前なら登録できる', async () => {
    vi.mocked(cache.increment).mockResolvedValue(1);
    vi.mocked(prisma.user_favorites.count).mockResolvedValue(MAX_FAVORITES_PER_USER - 1);
    vi.mocked(prisma.locations.findUniqueOrThrow).mockResolvedValue({ id: 'l' } as never);

    expect((await post()).status).toBe(200);
    expect(prisma.user_favorites.create).toHaveBeenCalled();
  });
});

describe('GET /api/favorites の件数の上限', () => {
  it('上限を超えた件数を取りに行かない', async () => {
    vi.mocked(prisma.user_favorites.findMany).mockResolvedValue([]);

    await GET();

    expect(prisma.user_favorites.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: MAX_FAVORITES_PER_USER }),
    );
  });

  it('DB が上限を超えて返しても、上限を超えた件数を返さない', async () => {
    const row = (i: number) => ({
      id: `id-${i}`,
      user_id: userId,
      location_id: `loc-${i}`,
      created_at: new Date('2026-11-01T00:00:00.000Z'),
      location: { name: 'n', latitude: 1, longitude: 2, region: null, prefecture: null },
    });
    vi.mocked(prisma.user_favorites.findMany).mockResolvedValue(
      Array.from({ length: MAX_FAVORITES_PER_USER + 5 }, (_, i) => row(i)) as never,
    );

    const body = await (await GET()).json();

    expect(body.favorites).toHaveLength(MAX_FAVORITES_PER_USER);
    expect(body.count).toBe(MAX_FAVORITES_PER_USER);
  });
});
