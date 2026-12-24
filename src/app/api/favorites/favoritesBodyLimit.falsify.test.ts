// 反証テスト（実装者とは別のモデルのエージェントが提案）
// 期待値: docs/reference/api-error-handling.md「エラーの分類と扱い」（上限 4,096 バイト、判定の順、413 は正常なエラーでログなし）
// および同「DB を使う入口」の 2（未ログイン 401・非 UUID 401）
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auth } from '@/auth';
import { cache } from '@/lib/cache/client';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { POST } from './route';

const LIMIT = 4096;
const validUserId = '11111111-1111-4111-8111-111111111111';

vi.mock('@/auth', () => ({ auth: vi.fn() }));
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
    user_favorites: { count: vi.fn(), create: vi.fn() },
  },
}));

const send = (body: BodyInit, headers?: Record<string, string>) =>
  POST(
    new NextRequest('https://app.test/api/favorites', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
      duplex: 'half',
    } as unknown as ConstructorParameters<typeof NextRequest>[1]),
  );

const chunkedOverLimitStream = (chunkBytes = 1024, maxChunks = 8) => {
  let sent = 0;
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (sent >= maxChunks) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(new Uint8Array(chunkBytes).fill(0x20));
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  return { stream, getSent: () => sent, cancel };
};

beforeEach(() => {
  vi.mocked(auth).mockResolvedValue({ user: { id: validUserId } } as never);
  vi.mocked(cache.increment).mockResolvedValue(1);
  vi.mocked(prisma.user_favorites.count).mockResolvedValue(0);
  vi.mocked(prisma.locations.findUniqueOrThrow).mockResolvedValue({ id: 'loc-1' } as never);
});

afterEach(() => vi.resetAllMocks());

describe('反証: POST /api/favorites の本文の大きさ', () => {
  it('小分けに届く本文が 4,096 バイトを超えたところで読むのをやめ、413 を返して DB に触れず、ログも残さない', async () => {
    const { stream, getSent, cancel } = chunkedOverLimitStream(1024, 8);

    const response = await send(stream);

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: 'Payload too large' });
    // 仕様: 上限を超えたところで読むのをやめる（1,024 × 5 = 5,120 > 4,096 で停止）
    expect(getSent()).toBe(5);
    expect(cancel).toHaveBeenCalled();
    // 仕様: DB の問い合わせの前・413 は正常なエラーなのでログを出さない
    expect(prisma.user_favorites.count).not.toHaveBeenCalled();
    expect(prisma.locations.createMany).not.toHaveBeenCalled();
    expect(prisma.user_favorites.create).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('上限を超える本文は、JSON でなくても 400 より先に 413 を返す', async () => {
    const response = await send('x'.repeat(LIMIT + 1));

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: 'Payload too large' });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    ['未ログイン', 401, () => vi.mocked(auth).mockResolvedValue(null as never)],
    [
      '非 UUID セッション',
      401,
      () => vi.mocked(auth).mockResolvedValue({ user: { id: 'not-a-uuid' } } as never),
    ],
    ['回数制限超過', 429, () => vi.mocked(cache.increment).mockResolvedValue(61)],
  ])('%sのときは本文を読まずに %i を返す', async (_label, status, setup) => {
    setup();
    const { stream, getSent } = chunkedOverLimitStream(1024, 8);

    const response = await send(stream);

    expect(response.status).toBe(status);
    // 仕様: 認証・回数制限・セッション検証が本文読み取りより先なので、1つも受け取らない
    expect(getSent()).toBe(0);
    expect(prisma.user_favorites.count).not.toHaveBeenCalled();
  });

  it('塊の境目で日本語の地点名が割れても、元の文字のまま登録する', async () => {
    const encoded = new TextEncoder().encode(
      JSON.stringify({ coordinates: { lat: 35.6, lng: 139.7, name: '東京湾' } }),
    );
    const cut = encoded.indexOf(0xe6) + 1; // 「東」の 1 バイト目の直後で分割
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded.slice(0, cut));
        controller.enqueue(encoded.slice(cut));
        controller.close();
      },
    });

    const response = await send(stream);

    expect(response.status).toBe(200);
    expect(prisma.locations.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: '東京湾' }),
      }),
    );
  });
});
