import { headers } from 'next/headers';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
import { cache } from '@/lib/cache/client';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import * as route from './route';

// verifyToken・deleteVerificationToken は実物を通し、差し替えるのは DB とログだけ。
// 守る状態: DB 障害を「リンクが無効・期限切れ」と見せない。確かめられないうちは確認済みにしない。
// 期待値: docs/reference/api-error-handling.md「DB を使う入口」の4、authentication.md「1. ユーザー登録」の「確認できないときは…」の表と直後の段落
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
// 回数制限は実物を通し、数える先の Redis と接続元のヘッダだけ差し替える
vi.mock('@/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/cache/client', () => ({ cache: { increment: vi.fn() } }));
vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  default: {
    users: { findUnique: vi.fn(), update: vi.fn() },
    verification_tokens: { findUnique: vi.fn(), delete: vi.fn() },
  },
}));

const location = (response: Response) => response.headers.get('location');
const errorPage = (error: string) => `/auth/verification-error?error=${error}`;

const dbDown = () =>
  new Prisma.PrismaClientKnownRequestError("Can't reach database server", {
    code: 'P1001',
    clientVersion: 'test',
  });

const givenToken = (expiresInMs = 60_000) =>
  vi.mocked(prisma.verification_tokens.findUnique).mockResolvedValue({
    email: 'owner@example.com',
    token: 'token-1',
    expires_at: new Date(Date.now() + expiresInMs),
  } as never);

const givenUser = () =>
  vi.mocked(prisma.users.findUnique).mockResolvedValue({ id: 'user-1' } as never);

const tokenDeleted = () =>
  expect(prisma.verification_tokens.delete).toHaveBeenCalledWith({ where: { token: 'token-1' } });

const post = (token?: string) =>
  route.POST(
    new NextRequest('https://app.test/api/auth/verify-email', {
      method: 'POST',
      body: new URLSearchParams(token ? { token } : {}),
    }),
  );

beforeEach(() => {
  vi.mocked(headers).mockResolvedValue(new Headers({ 'cf-connecting-ip': '203.0.113.1' }) as never);
  const counts = new Map<string, number>();
  vi.mocked(cache.increment).mockImplementation(async (key) => {
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count;
  });
});

afterEach(() => vi.resetAllMocks());

describe('POST /api/auth/verify-email', () => {
  it('リンクを開くだけでは確定しないよう、GET と HEAD を持たない', () => {
    expect(Object.keys(route)).toEqual(['POST']);
  });

  it('有効なトークンなら確認済みにして、303 で成功ページへ送る', async () => {
    givenToken();
    givenUser();

    const response = await post('token-1');

    expect(response.status).toBe(303);
    expect(location(response)).toBe('/auth/verification-success');
    expect(prisma.users.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { email_verified_at: expect.any(Date) },
    });
    tokenDeleted();
  });

  it('使用済みトークンの削除に失敗しても、warn を残して成功ページへ送る', async () => {
    givenToken();
    givenUser();
    vi.mocked(prisma.verification_tokens.delete).mockRejectedValue(dbDown());

    expect(location(await post('token-1'))).toBe('/auth/verification-success');
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('ユーザーが居なければトークンを消して、失敗として返す', async () => {
    givenToken();
    vi.mocked(prisma.users.findUnique).mockResolvedValue(null);

    expect(location(await post('token-1'))).toBe(errorPage('user_not_found'));
    tokenDeleted();
  });

  it('トークンが無いか、照会して見つからなければ確認済みにしない', async () => {
    expect(location(await post())).toBe(errorPage('missing_token'));
    expect(location(await post('bad'))).toBe(errorPage('invalid_token'));
    expect(prisma.users.update).not.toHaveBeenCalled();
  });

  it('期限切れのトークンは消して、確認済みにせず invalid_token にする', async () => {
    givenToken(-1000);
    givenUser();

    expect(location(await post('token-1'))).toBe(errorPage('invalid_token'));
    expect(prisma.users.update).not.toHaveBeenCalled();
    tokenDeleted();
  });

  it('期限切れのトークンは、削除に失敗しても invalid_token のまま', async () => {
    givenToken(-1000);
    givenUser();
    vi.mocked(prisma.verification_tokens.delete).mockRejectedValue(dbDown());

    expect(location(await post('token-1'))).toBe(errorPage('invalid_token'));
    expect(prisma.users.update).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['トークンの照会', () => prisma.verification_tokens.findUnique],
    ['ユーザーの照会', () => prisma.users.findUnique],
    ['確認済みへの更新', () => prisma.users.update],
  ])(
    '%sが DB 障害なら、303 で unavailable に送り、DB_ERROR のログ1件を残す',
    async (_label, query) => {
      givenToken();
      givenUser();
      const error = dbDown();
      vi.mocked(query()).mockRejectedValue(error);

      const response = await post('token-1');

      expect(response.status).toBe(303);
      expect(location(response)).toBe(errorPage('unavailable'));
      expect(vi.mocked(logger.error).mock.calls).toEqual([
        [
          expect.objectContaining({ type: 'DB_ERROR', code: 'P1001', err: error }),
          expect.any(String),
        ],
      ]);
      expect(logger.warn).not.toHaveBeenCalled();
      // リンクは有効なまま。トークンは消さない
      expect(prisma.verification_tokens.delete).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['トークンの照会', () => prisma.verification_tokens.findUnique],
    ['確認済みへの更新', () => prisma.users.update],
  ])('%sの想定外の例外は server_error にし、DB_ERROR にしない', async (_label, query) => {
    givenToken();
    givenUser();
    const error = new Error('boom');
    vi.mocked(query()).mockRejectedValue(error);

    expect(location(await post('token-1'))).toBe(errorPage('server_error'));
    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [{ err: error }, 'Email verification error'],
    ]);
  });
});

// 反証テスト（実装とは別のエージェントが提案）
// 期待値: docs/reference/authentication.md の確認できないときの表と直後の段落、
// docs/reference/api-error-handling.md の logDatabaseError の判定対象と「DB を使う入口」の4
describe('POST /api/auth/verify-email（反証）', () => {
  const p2039 = (sqlState: string) =>
    new Prisma.PrismaClientKnownRequestError('Database error', {
      code: 'P2039',
      clientVersion: 'test',
      meta: { driverAdapterError: { cause: { originalCode: sqlState } } },
    });

  it.each([
    [
      'Prisma の初期化エラー',
      () => new Prisma.PrismaClientInitializationError('down', 'test', 'P1001'),
    ],
    ['pg の切断（生の Error）', () => new Error('Connection terminated unexpectedly')],
    ['P2039 / SQLSTATE 57P01', () => p2039('57P01')],
    [
      'P2024（プールの枯渇）',
      () =>
        new Prisma.PrismaClientKnownRequestError('pool', { code: 'P2024', clientVersion: 'test' }),
    ],
  ])(
    'トークンの照会で %s が起きたら unavailable にし、invalid_token にしない',
    async (_name, failure) => {
      vi.mocked(prisma.verification_tokens.findUnique).mockRejectedValue(failure());

      const response = await post('token-1');

      expect(response.status).toBe(303);
      expect(location(response)).toBe(errorPage('unavailable'));
      expect(vi.mocked(logger.error).mock.calls).toEqual([
        [expect.objectContaining({ type: 'DB_ERROR' }), 'Database request failed'],
      ]);
      expect(prisma.users.update).not.toHaveBeenCalled();
    },
  );

  it('クエリの誤り（P2039 / SQLSTATE 42601）は server_error にして、確認済みにしない', async () => {
    givenToken();
    vi.mocked(prisma.users.findUnique).mockRejectedValue(p2039('42601'));

    expect(location(await post('token-1'))).toBe(errorPage('server_error'));
    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [{ err: expect.anything() }, 'Email verification error'],
    ]);
    expect(prisma.users.update).not.toHaveBeenCalled();
  });

  it('ユーザーが居ないときトークンの削除に失敗しても、warn を残して user_not_found のまま', async () => {
    givenToken();
    vi.mocked(prisma.users.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.verification_tokens.delete).mockRejectedValue(dbDown());

    expect(location(await post('token-1'))).toBe(errorPage('user_not_found'));
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
    expect(prisma.users.update).not.toHaveBeenCalled();
  });

  it('確認済みにするのは、トークンのメールアドレスの利用者だけ', async () => {
    givenToken(); // owner@example.com
    vi.mocked(prisma.users.findUnique).mockImplementation((async (args: {
      where: { email?: string };
    }) =>
      args.where.email === 'owner@example.com'
        ? { id: 'owner-id' }
        : { id: 'someone-else' }) as never);

    expect(location(await post('token-1'))).toBe('/auth/verification-success');
    expect(prisma.users.update).toHaveBeenCalledWith({
      where: { id: 'owner-id' },
      data: { email_verified_at: expect.any(Date) },
    });
  });

  it('同じ接続元から1時間10回を超えると、トークンを引かずに失敗ページへ送り、warn を残す', async () => {
    givenToken();
    givenUser();
    for (let i = 0; i < 10; i++) {
      await post('token-1');
    }
    vi.mocked(prisma.verification_tokens.findUnique).mockClear();

    const response = await post('token-1');

    expect(response.status).toBe(303);
    expect(location(response)).toBe(errorPage('rate_limited'));
    expect(prisma.verification_tokens.findUnique).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('Redis が使えないときは制限せず、確認を進める', async () => {
    vi.mocked(cache.increment).mockResolvedValue(null);
    givenToken();
    givenUser();

    expect(location(await post('token-1'))).toBe('/auth/verification-success');
  });
});

// 反証テスト（Antigravity が「期限ちょうどの境界と削除の競合」の観点で提案し、実装者が取り込んだ。仕様: #549、docs/reference/authentication.md）
describe('POST /api/auth/verify-email（期限ちょうど）', () => {
  const NOW = new Date('2026-12-19T00:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('期限の1ms前は確認済みにし、期限ちょうどは確認済みにせず invalid_token にする', async () => {
    givenToken(1);
    givenUser();
    const valid = await post('token-1');
    expect(location(valid)).toBe('/auth/verification-success');
    expect(prisma.users.update).toHaveBeenCalledTimes(1);

    vi.mocked(prisma.users.update).mockClear();
    vi.mocked(prisma.verification_tokens.delete).mockClear();
    givenToken(0);
    const exact = await post('token-1');
    expect(exact.status).toBe(303);
    expect(location(exact)).toBe(errorPage('invalid_token'));
    expect(prisma.users.update).not.toHaveBeenCalled();
    tokenDeleted();
  });

  it('期限ちょうどに削除が競合（P2025）しても、500 にせず invalid_token と warn で返す', async () => {
    givenToken(0);
    givenUser();
    vi.mocked(prisma.verification_tokens.delete).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Record to delete does not exist.', {
        code: 'P2025',
        clientVersion: 'test',
      }),
    );

    const res = await post('token-1');
    expect(res.status).toBe(303);
    expect(location(res)).toBe(errorPage('invalid_token'));
    expect(prisma.users.update).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

// 期待値: docs/reference/api-error-handling.md「エラーの分類と扱い」の本文の大きさ（4,096 バイトまで。超えたら 413）
describe('POST /api/auth/verify-email（本文の大きさ）', () => {
  const LIMIT = 4096;
  const send = (body: BodyInit, headers?: Record<string, string>) =>
    route.POST(
      new NextRequest('https://app.test/api/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body,
        duplex: 'half', // ReadableStream を渡すときに要る
      } as unknown as ConstructorParameters<typeof NextRequest>[1]),
    );
  const formOfBytes = (n: number) => {
    const head = 'token=token-1&pad=';
    return head + 'a'.repeat(n - head.length);
  };

  it.each([
    ['上限を1バイト超える本文', () => send(formOfBytes(LIMIT + 1))],
    [
      'Content-Length が実際より小さい本文',
      () => send(formOfBytes(LIMIT + 1), { 'content-length': '10' }),
    ],
    [
      'Content-Length が無く、小分けに届く本文',
      () => send(new Blob([formOfBytes(LIMIT + 1)]).stream()),
    ],
  ])('%sは 413 で、トークンを照会しない', async (_name, request) => {
    givenToken();
    givenUser();

    const response = await request();

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: 'Payload too large' });
    expect(prisma.verification_tokens.findUnique).not.toHaveBeenCalled();
    expect(prisma.users.update).not.toHaveBeenCalled();
  });

  it('回数の上限を超えていれば、大きな本文でも 303 で rate_limited を先に返す', async () => {
    vi.mocked(cache.increment).mockResolvedValue(11);

    const response = await send(formOfBytes(LIMIT + 1));

    expect(response.status).toBe(303);
    expect(location(response)).toBe(errorPage('rate_limited'));
    expect(prisma.verification_tokens.findUnique).not.toHaveBeenCalled();
  });

  it('上限ちょうどの本文は通す', async () => {
    givenToken();
    givenUser();

    expect(location(await send(formOfBytes(LIMIT)))).toBe('/auth/verification-success');
  });

  it('符号化された token は、元の文字に戻して照会する', async () => {
    await send('token=a%2Bb+c%26d');

    expect(prisma.verification_tokens.findUnique).toHaveBeenCalledWith({
      where: { token: 'a+b c&d' },
    });
  });
});
