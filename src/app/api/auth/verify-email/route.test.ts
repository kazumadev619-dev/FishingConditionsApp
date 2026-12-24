import { inspect } from 'node:util';
import bcrypt from 'bcrypt';
import { headers } from 'next/headers';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
import { cache } from '@/lib/cache/client';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { reserveLoginAttempt } from '@/lib/rateLimit';
import * as route from './route';

// verifyToken・deleteVerificationToken は実物を通し、差し替えるのは DB とログだけ。
// 守る状態: DB 障害を「リンクが無効・期限切れ」と見せない。確かめられないうちは確認済みにしない。
// 期待値: docs/reference/api-error-handling.md「DB を使う入口」の4、authentication.md「1. ユーザー登録」の「確認できないときは…」の表と直後の段落
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
// 回数制限は実物を通し、数える先の Redis と接続元のヘッダだけ差し替える
vi.mock('@/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/cache/client', () => ({ cache: { increment: vi.fn(), decrement: vi.fn() } }));
vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  default: {
    users: { findUnique: vi.fn(), updateMany: vi.fn() },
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

const PASSWORD = 'Tsuri-2026!';
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);

const givenUser = (user: object = {}) => {
  vi.mocked(prisma.users.findUnique).mockResolvedValue({
    id: 'user-1',
    email: 'owner@example.com',
    password_hash: PASSWORD_HASH,
    email_verified_at: null,
    ...user,
  } as never);
  vi.mocked(prisma.users.updateMany).mockResolvedValue({ count: 1 });
};

const tokenDeleted = () =>
  expect(prisma.verification_tokens.delete).toHaveBeenCalledWith({ where: { token: 'token-1' } });

const post = (token?: string, password = PASSWORD) =>
  route.POST(
    new NextRequest('https://app.test/api/auth/verify-email', {
      method: 'POST',
      body: new URLSearchParams(token ? { token, password } : {}),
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
  vi.mocked(cache.decrement).mockImplementation(async (key) => {
    const count = (counts.get(key) ?? 0) - 1;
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
    // 読んだときのパスワードのままで、まだ確認が済んでいない行だけに当てる
    expect(prisma.users.updateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', password_hash: PASSWORD_HASH, email_verified_at: null },
      data: { email_verified_at: expect.any(Date) },
    });
    tokenDeleted();
  });

  it('パスワードが違えば確認済みにせず、リンクを残して同じ画面へ 303 で戻す', async () => {
    givenToken();
    givenUser();

    const response = await post('token-1', 'Wrong-2026!');

    expect(response.status).toBe(303);
    expect(location(response)).toBe('/auth/verify-email?token=token-1&error=password');
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
    expect(prisma.verification_tokens.delete).not.toHaveBeenCalled();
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
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
  });

  it('期限切れのトークンは消して、確認済みにせず invalid_token にする', async () => {
    givenToken(-1000);
    givenUser();

    expect(location(await post('token-1'))).toBe(errorPage('invalid_token'));
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
    tokenDeleted();
  });

  it('期限切れのトークンは、削除に失敗しても invalid_token のまま', async () => {
    givenToken(-1000);
    givenUser();
    vi.mocked(prisma.verification_tokens.delete).mockRejectedValue(dbDown());

    expect(location(await post('token-1'))).toBe(errorPage('invalid_token'));
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['トークンの照会', () => prisma.verification_tokens.findUnique],
    ['ユーザーの照会', () => prisma.users.findUnique],
    ['確認済みへの更新', () => prisma.users.updateMany],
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
    ['確認済みへの更新', () => prisma.users.updateMany],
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

// 期待値: docs/reference/authentication.md「1. ユーザー登録」のパスワードと回数制限の段落
describe('POST /api/auth/verify-email（パスワード）', () => {
  const fromIp = (ip: string) =>
    vi.mocked(headers).mockResolvedValue(new Headers({ 'cf-connecting-ip': ip }) as never);

  it.each([
    ['空', '', PASSWORD_HASH],
    ['大文字と小文字だけが違う', PASSWORD.toLowerCase(), PASSWORD_HASH],
    ['前後に空白がある', ` ${PASSWORD} `, PASSWORD_HASH],
    // 登録・ログインと同じ上限（128文字）
    ['129文字', 'a'.repeat(129), bcrypt.hashSync('a'.repeat(128), 4)],
    ['保存されたパスワードが無い', PASSWORD, null],
  ])('パスワードが%sなら、確認済みにせず同じ画面へ戻す', async (_name, password, password_hash) => {
    givenToken();
    givenUser({ password_hash });

    expect(location(await post('token-1', password))).toBe(
      '/auth/verify-email?token=token-1&error=password',
    );
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
    expect(prisma.verification_tokens.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['日本語', 'あ'.repeat(128)],
    ['記号', `${'%&+= #'.repeat(21)}%&`],
    ['絵文字', '🎣'.repeat(64)],
  ])(
    '128文字の%sのパスワードと64文字の token は、本文の上限に収まり確認できる',
    async (_name, password) => {
      expect(password).toHaveLength(128);
      givenToken();
      givenUser({ password_hash: bcrypt.hashSync(password, 4) });

      expect(location(await post('f'.repeat(64), password))).toBe('/auth/verification-success');
    },
  );

  it.each([
    ['パスワードで登録した人', PASSWORD_HASH],
    ['Google だけで登録した人', null],
  ])(
    'すでに確認が済んでいれば（%s）、確認の日時を変えず、枠も使わずに成功ページへ送る',
    async (_name, password_hash) => {
      givenToken();
      givenUser({ password_hash, email_verified_at: new Date('2026-12-01T00:00:00Z') });

      for (let i = 0; i < 6; i++) {
        expect(location(await post('token-1', ''))).toBe('/auth/verification-success');
      }
      expect(prisma.users.updateMany).not.toHaveBeenCalled();
      tokenDeleted();
      expect((await reserveLoginAttempt('owner@example.com')).limited).toBe(false);
    },
  );

  // 更新が0件: 読んだ後に、二重の送信で確認が済んだか、行が消えた・変わった
  it.each([
    ['確認が済んでいた', { email_verified_at: new Date() }, '/auth/verification-success'],
    ['行が無い', null, errorPage('invalid_token')],
    ['行が変わって未確認の', { email_verified_at: null }, errorPage('invalid_token')],
  ])('更新が0件で、%sときの行き先を分け、枠は返す', async (_name, current, destination) => {
    for (let i = 0; i < 6; i++) {
      givenToken();
      givenUser();
      vi.mocked(prisma.users.updateMany).mockResolvedValue({ count: 0 });
      vi.mocked(prisma.users.findUnique).mockImplementation((async (args: {
        where: { id?: string };
      }) =>
        args.where.id === 'user-1'
          ? current
          : { id: 'user-1', email: 'owner@example.com', password_hash: PASSWORD_HASH }) as never);

      expect(location(await post('token-1'))).toBe(destination);
    }
    tokenDeleted();
  });

  it('違うパスワードが同じアドレスで15分に5回を超えると、接続元が違っても bcrypt を呼ばずに rate_limited へ送り、リンクは残す', async () => {
    givenToken();
    givenUser();
    for (let i = 0; i < 5; i++) {
      fromIp(`203.0.113.${i}`);
      expect(location(await post('token-1', 'Wrong-2026!'))).toContain('error=password');
    }
    const compare = vi.spyOn(bcrypt, 'compare');
    fromIp('203.0.113.100');

    const response = await post('token-1');

    expect(response.status).toBe(303);
    expect(location(response)).toBe(errorPage('rate_limited'));
    expect(compare).not.toHaveBeenCalled();
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
    expect(prisma.verification_tokens.delete).not.toHaveBeenCalled();
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      [{ route: '/api/auth/verify-email' }, 'Rate limit exceeded'],
    ]);
    compare.mockRestore();
  });

  it('枠はログインと共有し、アドレスの大文字小文字は区別しない', async () => {
    givenToken();
    givenUser();
    for (let i = 0; i < 3; i++) await post('token-1', 'Wrong-2026!');
    for (let i = 0; i < 2; i++) {
      expect((await reserveLoginAttempt('Owner@Example.com')).limited).toBe(false);
    }

    expect((await reserveLoginAttempt('OWNER@example.com')).limited).toBe(true);
    expect(location(await post('token-1'))).toBe(errorPage('rate_limited'));
  });

  it('合ったときと DB 障害のときは枠を返す', async () => {
    givenToken();
    givenUser();
    for (let i = 0; i < 3; i++) await post('token-1');
    vi.mocked(prisma.users.updateMany).mockRejectedValue(dbDown());
    for (let i = 0; i < 3; i++) {
      expect(location(await post('token-1'))).toBe(errorPage('unavailable'));
    }

    for (let i = 0; i < 5; i++) {
      expect((await reserveLoginAttempt('owner@example.com')).limited).toBe(false);
    }
  });

  it('無効な token では、アドレスの枠を減らさない', async () => {
    givenUser();
    for (let i = 0; i < 6; i++) {
      expect(location(await post('bad', 'Wrong-2026!'))).toBe(errorPage('invalid_token'));
    }

    expect((await reserveLoginAttempt('owner@example.com')).limited).toBe(false);
  });

  it('パスワードと token を、ログにも失敗ページの URL にも出さない', async () => {
    givenToken();
    givenUser();
    vi.mocked(prisma.users.updateMany).mockRejectedValue(new Error('boom'));
    const failed = location(await post('token-1'));
    for (let i = 0; i < 6; i++) await post('token-1', 'Wrong-2026!');
    const limited = location(await post('token-1'));

    expect([failed, limited]).toEqual([errorPage('server_error'), errorPage('rate_limited')]);
    const logged = inspect(
      [vi.mocked(logger.error).mock.calls, vi.mocked(logger.warn).mock.calls],
      {
        depth: null,
      },
    );
    expect(logged).toContain('boom');
    expect(logged).not.toMatch(/2026!|token-1/);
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
      expect(prisma.users.updateMany).not.toHaveBeenCalled();
    },
  );

  it('クエリの誤り（P2039 / SQLSTATE 42601）は server_error にして、確認済みにしない', async () => {
    givenToken();
    vi.mocked(prisma.users.findUnique).mockRejectedValue(p2039('42601'));

    expect(location(await post('token-1'))).toBe(errorPage('server_error'));
    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [{ err: expect.anything() }, 'Email verification error'],
    ]);
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
  });

  it('ユーザーが居ないときトークンの削除に失敗しても、warn を残して user_not_found のまま', async () => {
    givenToken();
    vi.mocked(prisma.users.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.verification_tokens.delete).mockRejectedValue(dbDown());

    expect(location(await post('token-1'))).toBe(errorPage('user_not_found'));
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
  });

  it('確認済みにするのは、トークンのメールアドレスの利用者だけ', async () => {
    givenToken(); // owner@example.com
    vi.mocked(prisma.users.findUnique).mockImplementation((async (args: {
      where: { email?: string };
    }) =>
      args.where.email === 'owner@example.com'
        ? { id: 'owner-id', email: 'owner@example.com', password_hash: PASSWORD_HASH }
        : { id: 'someone-else', email: 'x@example.com', password_hash: PASSWORD_HASH }) as never);
    vi.mocked(prisma.users.updateMany).mockResolvedValue({ count: 1 });

    expect(location(await post('token-1'))).toBe('/auth/verification-success');
    expect(prisma.users.updateMany).toHaveBeenCalledWith({
      where: { id: 'owner-id', password_hash: PASSWORD_HASH, email_verified_at: null },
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
    expect(prisma.users.updateMany).toHaveBeenCalledTimes(1);

    vi.mocked(prisma.users.updateMany).mockClear();
    vi.mocked(prisma.verification_tokens.delete).mockClear();
    givenToken(0);
    const exact = await post('token-1');
    expect(exact.status).toBe(303);
    expect(location(exact)).toBe(errorPage('invalid_token'));
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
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
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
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
      }),
    );
  const formOfBytes = (n: number) => {
    const head = `token=token-1&password=${encodeURIComponent(PASSWORD)}&pad=`;
    return head + 'a'.repeat(n - head.length);
  };

  it.each([
    ['上限を1バイト超える本文', () => send(formOfBytes(LIMIT + 1))],
    [
      'Content-Length が実際より小さい本文',
      () => send(formOfBytes(LIMIT + 1), { 'content-length': '10' }),
    ],
  ])('%sは 413 で、トークンを照会しない', async (_name, request) => {
    givenToken();
    givenUser();

    const response = await request();

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: 'Payload too large' });
    expect(prisma.verification_tokens.findUnique).not.toHaveBeenCalled();
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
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
