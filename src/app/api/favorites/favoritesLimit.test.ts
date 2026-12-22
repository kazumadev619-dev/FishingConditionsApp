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

// 期待値: docs/reference/api-error-handling.md「エラーの分類と扱い」の本文の大きさ（4,096 バイトまで。超えたら 413）
describe('POST /api/favorites の本文の大きさ', () => {
  const LIMIT = 4096;
  const valid = JSON.stringify({ coordinates: { lat: 35.6, lng: 139.7, name: '地点' } });
  /** JSON の末尾に空白を足し、UTF-8 でちょうど n バイトの本文にする（空白は JSON として有効） */
  const padToBytes = (n: number) =>
    valid + ' '.repeat(n - new TextEncoder().encode(valid).byteLength);
  const send = (body: BodyInit, headers?: Record<string, string>) =>
    POST(
      new NextRequest('https://app.test/api/favorites', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
        duplex: 'half', // ReadableStream を渡すときに要る
      } as unknown as ConstructorParameters<typeof NextRequest>[1]),
    );
  const givenAccepted = () => {
    vi.mocked(cache.increment).mockResolvedValue(1);
    vi.mocked(prisma.user_favorites.count).mockResolvedValue(0);
    vi.mocked(prisma.locations.findUniqueOrThrow).mockResolvedValue({ id: 'l' } as never);
  };

  it.each([
    ['上限を1バイト超える本文', () => send(padToBytes(LIMIT + 1))],
    [
      'Content-Length が実際より小さい本文',
      () => send(padToBytes(LIMIT + 1), { 'content-length': '10' }),
    ],
    [
      'Content-Length が無く、小分けに届く本文',
      () => send(new Blob([padToBytes(LIMIT + 1)]).stream()),
    ],
  ])('%sは 413 で、DB に触れない', async (_name, request) => {
    givenAccepted();

    const response = await request();

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: 'Payload too large' });
    expect(prisma.user_favorites.count).not.toHaveBeenCalled();
    expect(prisma.locations.createMany).not.toHaveBeenCalled();
    expect(prisma.user_favorites.create).not.toHaveBeenCalled();
  });

  it('上限ちょうどの本文は通す', async () => {
    givenAccepted();

    expect((await send(padToBytes(LIMIT))).status).toBe(200);
  });

  it('日本語で上限（200 文字）まで埋めた地点名も通す', async () => {
    givenAccepted();
    const name = 'あ'.repeat(200);

    const response = await send(JSON.stringify({ coordinates: { lat: 35.6, lng: 139.7, name } }));

    expect(response.status).toBe(200);
  });

  it('回数の上限を超えていれば、大きな本文でも 429 を先に返す', async () => {
    vi.mocked(cache.increment).mockResolvedValue(61);

    expect((await send(padToBytes(LIMIT + 1))).status).toBe(429);
  });
});
