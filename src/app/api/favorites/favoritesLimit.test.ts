import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cache } from '@/lib/cache/client';
import prisma from '@/lib/prisma';
import { GET } from './handlers/getFavorites';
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
  it('回数は利用者と経路ごとのキーで、60 秒の窓で数える', async () => {
    vi.mocked(cache.increment).mockResolvedValue(1);
    vi.mocked(prisma.user_favorites.count).mockResolvedValue(0);
    vi.mocked(prisma.locations.findUniqueOrThrow).mockResolvedValue({ id: 'l' } as never);

    await post();

    expect(cache.increment).toHaveBeenCalledWith(`ratelimit:favorites-add:${userId}`, 60);
  });

  it('件数が上限の利用者でも、不正な入力は 400 で、件数を数えない', async () => {
    vi.mocked(cache.increment).mockResolvedValue(1);
    vi.mocked(prisma.user_favorites.count).mockResolvedValue(100);

    const response = await POST(
      new NextRequest('https://app.test/api/favorites', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ locationId: 'not-a-uuid' }),
      }),
    );

    expect(response.status).toBe(400);
    expect(prisma.user_favorites.count).not.toHaveBeenCalled();
  });

  it('件数が上限に達した利用者の登録は 422 で拒み、locations に行を作らない', async () => {
    vi.mocked(cache.increment).mockResolvedValue(1);
    vi.mocked(prisma.user_favorites.count).mockResolvedValue(100);

    const response = await post();

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({ error: 'Favorites limit reached' });
    expect(prisma.user_favorites.count).toHaveBeenCalledWith({ where: { user_id: userId } });
    expect(prisma.locations.createMany).not.toHaveBeenCalled();
    expect(prisma.user_favorites.create).not.toHaveBeenCalled();
  });

  it('上限の1件手前なら登録できる', async () => {
    vi.mocked(cache.increment).mockResolvedValue(1);
    vi.mocked(prisma.user_favorites.count).mockResolvedValue(99);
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
      expect.objectContaining({ take: 100 }),
    );
  });
});
