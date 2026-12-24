// 反証テスト（実装者とは別のモデルのエージェントが提案）
// 期待値: docs/reference/api-error-handling.md「エラーの分類と扱い」（上限 4,096 バイト、回数制限（303）のあと、413 は正常なエラーでログなし）、
// docs/reference/authentication.md「1. ユーザー登録」
import { headers } from 'next/headers';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cache } from '@/lib/cache/client';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { POST } from './route';

const LIMIT = 4096;

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock('@/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/cache/client', () => ({ cache: { increment: vi.fn() } }));
vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  default: {
    users: { findUnique: vi.fn(), updateMany: vi.fn() },
    verification_tokens: { findUnique: vi.fn(), delete: vi.fn() },
  },
}));

const send = (body?: BodyInit, extraHeaders?: Record<string, string>) =>
  POST(
    new NextRequest('https://app.test/api/auth/verify-email', {
      method: 'POST',
      headers: extraHeaders,
      body,
      ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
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
        controller.enqueue(new Uint8Array(chunkBytes).fill(0x61));
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  return { stream, getSent: () => sent, cancel };
};

beforeEach(() => {
  vi.mocked(headers).mockResolvedValue(new Headers({ 'cf-connecting-ip': '203.0.113.9' }) as never);
  vi.mocked(cache.increment).mockResolvedValue(1);
});

afterEach(() => vi.resetAllMocks());

describe('反証: POST /api/auth/verify-email の本文の大きさ', () => {
  it('回数制限を超えているときは、本文を読まずに 303 rate_limited を返す', async () => {
    vi.mocked(cache.increment).mockResolvedValue(11);
    const { stream, getSent } = chunkedOverLimitStream(1024, 8);

    const response = await send(stream, {
      'content-type': 'application/x-www-form-urlencoded',
    });

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/auth/verification-error?error=rate_limited');
    // 仕様: 回数制限（303）のあとに本文を読むので、1つも受け取らない
    expect(getSent()).toBe(0);
    expect(prisma.verification_tokens.findUnique).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('小分けに届く本文が 4,096 バイトを超えたところで読むのをやめ、413 を返して照会せず、ログも残さない', async () => {
    const { stream, getSent, cancel } = chunkedOverLimitStream(1024, 8);

    const response = await send(stream, {
      'content-type': 'application/x-www-form-urlencoded',
    });

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: 'Payload too large' });
    // 仕様: 上限を超えたところで読むのをやめる（1,024 × 5 = 5,120 > 4,096 で停止）
    expect(getSent()).toBe(5);
    expect(cancel).toHaveBeenCalled();
    expect(prisma.verification_tokens.findUnique).not.toHaveBeenCalled();
    // 仕様: 413 は正常なエラーなのでログを出さない
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('文字数は 4,096 未満でも UTF-8 バイト数が 4,096 を超える本文は 413 で、トークンを照会しない', async () => {
    const body = `token=token-1&pad=${'あ'.repeat(1360)}`; // 1,378 文字 / 4,098 バイト
    expect(body.length).toBeLessThan(LIMIT);
    expect(new TextEncoder().encode(body).byteLength).toBeGreaterThan(LIMIT);

    const response = await send(body, {
      'content-type': 'application/x-www-form-urlencoded',
    });

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: 'Payload too large' });
    expect(prisma.verification_tokens.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    [
      'application/json',
      () => send(JSON.stringify({ token: 'token-1' }), { 'content-type': 'application/json' }),
    ],
    [
      'multipart/form-data',
      () => {
        const fd = new FormData();
        fd.set('token', 'token-1');
        return send(fd);
      },
    ],
    ['本文なし・Content-Type なし', () => send()],
  ])(
    '本文から token を読み取れないとき（%s）は 303 で missing_token に送り、照会せず、ログも残さない',
    async (_label, run) => {
      const response = await run();

      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('/auth/verification-error?error=missing_token');
      expect(prisma.verification_tokens.findUnique).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );
});
