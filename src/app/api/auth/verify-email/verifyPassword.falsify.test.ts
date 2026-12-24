// 反証テスト（実装者とは別のモデルのエージェント Antigravity が提案し、実装者が既存のテストとの重なりを除いて取り込んだ）
// 期待値: docs/reference/authentication.md「1. ユーザー登録」「2. ログイン」「4. Google OAuth認証」、
// docs/reference/api-error-handling.md「DB を使う入口」の4
import bcrypt from 'bcrypt';
import { headers } from 'next/headers';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
import { cache } from '@/lib/cache/client';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { reserveLoginAttempt } from '@/lib/rateLimit';
import { POST } from './route';

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock('@/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/cache/client', () => ({ cache: { increment: vi.fn(), decrement: vi.fn() } }));
vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  default: {
    users: { findUnique: vi.fn(), updateMany: vi.fn() },
    verification_tokens: { findUnique: vi.fn(), delete: vi.fn() },
  },
}));

const PASSWORD = 'Tsuri-2026!';
const OTHER_PASSWORD = 'Wrong-2026!';
const USER = {
  id: 'user-1',
  email: 'owner@example.com',
  password_hash: bcrypt.hashSync(PASSWORD, 4),
  email_verified_at: null,
};
const SAME_PAGE = '/auth/verify-email?token=token-1&error=password';

const location = (response: Response) => response.headers.get('location');
const errorPage = (error: string) => `/auth/verification-error?error=${error}`;
const fromIp = (ip: string) =>
  vi.mocked(headers).mockResolvedValue(new Headers({ 'cf-connecting-ip': ip }) as never);

const givenToken = (token = 'token-1', expiresInMs = 60_000) =>
  vi.mocked(prisma.verification_tokens.findUnique).mockResolvedValue({
    email: USER.email,
    token,
    expires_at: new Date(Date.now() + expiresInMs),
  } as never);
const givenUser = (user: object = {}) =>
  vi.mocked(prisma.users.findUnique).mockResolvedValue({ ...USER, ...user } as never);

const post = (form: Record<string, string>) =>
  POST(
    new NextRequest('https://app.test/api/auth/verify-email', {
      method: 'POST',
      body: new URLSearchParams(form),
    }),
  );

const counts = new Map<string, number>();
const add = (key: string, n: number) => {
  const count = (counts.get(key) ?? 0) + n;
  counts.set(key, count);
  return count;
};
/** ログインと共有する枠のうち、使われたままの数 */
const usedLoginSlots = () =>
  [...counts].filter(([key, n]) => key.startsWith('ratelimit:login:') && n !== 0);
/** 残りの回数を数える（数えながら枠を使い切る） */
const remainingAttempts = async () => {
  let remaining = 0;
  while (!(await reserveLoginAttempt(USER.email)).limited) remaining += 1;
  return remaining;
};

beforeEach(() => {
  fromIp('203.0.113.10');
  counts.clear();
  vi.mocked(cache.increment).mockImplementation(async (key) => add(key, 1));
  vi.mocked(cache.decrement).mockImplementation(async (key) => add(key, -1));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('反証: POST /api/auth/verify-email（パスワード）', () => {
  it('確認の途中で Google ログインが別の id の行を作り直していたら、invalid_token にしてリンクを消し、枠を返す', async () => {
    givenToken();
    let recreated = false;
    vi.mocked(prisma.users.findUnique).mockImplementation((async (args: {
      where: { id?: string; email?: string };
    }) => {
      if (!recreated) return USER;
      return args.where.email
        ? { ...USER, id: 'user-2', password_hash: null, email_verified_at: new Date() }
        : null;
    }) as never);
    vi.mocked(prisma.users.updateMany).mockImplementation((async () => {
      recreated = true;
      return { count: 0 };
    }) as never);

    expect(location(await post({ token: 'token-1', password: PASSWORD }))).toBe(
      errorPage('invalid_token'),
    );
    expect(prisma.verification_tokens.delete).toHaveBeenCalledWith({ where: { token: 'token-1' } });
    expect(usedLoginSlots()).toEqual([]);
  });

  it('更新が0件のあとの読み直しが DB 障害なら、unavailable にしてリンクを残し、枠を返す', async () => {
    givenToken();
    const error = new Prisma.PrismaClientKnownRequestError("Can't reach database server", {
      code: 'P1001',
      clientVersion: 'test',
    });
    vi.mocked(prisma.users.findUnique)
      .mockResolvedValueOnce(USER as never)
      .mockRejectedValueOnce(error);
    vi.mocked(prisma.users.updateMany).mockResolvedValue({ count: 0 });

    expect(location(await post({ token: 'token-1', password: PASSWORD }))).toBe(
      errorPage('unavailable'),
    );
    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [
        expect.objectContaining({ type: 'DB_ERROR', code: 'P1001', err: error }),
        expect.any(String),
      ],
    ]);
    expect(prisma.verification_tokens.delete).not.toHaveBeenCalled();
    expect(usedLoginSlots()).toEqual([]);
  });

  it('本文に password の項目が無ければ、同じ画面へ戻し、枠を1回使う', async () => {
    givenToken();
    givenUser();

    expect(location(await post({ token: 'token-1' }))).toBe(SAME_PAGE);
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(await remainingAttempts()).toBe(4);
  });

  // 上限を超える入力では bcrypt を呼ばない（「2. ログイン」の手順3と同じ）
  it('129文字のパスワードは bcrypt を呼ばずに同じ画面へ戻し、枠を1回使う', async () => {
    givenToken();
    givenUser();
    const compare = vi.spyOn(bcrypt, 'compare');

    expect(location(await post({ token: 'token-1', password: 'a'.repeat(129) }))).toBe(SAME_PAGE);
    expect(compare).not.toHaveBeenCalled();
    expect(await remainingAttempts()).toBe(4);
  });

  it('接続元の枠（15分10回）を使い切っていれば、bcrypt を呼ばずに rate_limited へ送り、アドレスの枠は使わない', async () => {
    for (let i = 0; i < 10; i++) {
      await reserveLoginAttempt(`other${i}@example.com`);
    }
    givenToken();
    givenUser();
    const compare = vi.spyOn(bcrypt, 'compare');

    expect(location(await post({ token: 'token-1', password: PASSWORD }))).toBe(
      errorPage('rate_limited'),
    );
    expect(compare).not.toHaveBeenCalled();
    expect(prisma.verification_tokens.delete).not.toHaveBeenCalled();

    fromIp('203.0.113.11');
    expect(await remainingAttempts()).toBe(5);
  });

  it('期限切れのトークンと、利用者がいないときは、ログインと共有する枠を取らない', async () => {
    givenUser();
    givenToken('token-1', -1000);
    expect(location(await post({ token: 'token-1', password: OTHER_PASSWORD }))).toBe(
      errorPage('invalid_token'),
    );

    givenToken();
    vi.mocked(prisma.users.findUnique).mockResolvedValue(null);
    expect(location(await post({ token: 'token-1', password: OTHER_PASSWORD }))).toBe(
      errorPage('user_not_found'),
    );

    expect([...counts.keys()].filter((key) => key.startsWith('ratelimit:login:'))).toEqual([]);
  });

  // 同時に届いても、bcrypt まで届くのは上限の数まで（「2. ログイン」の手順3）
  it('違うパスワードが同時に6件届いたら、bcrypt を呼ぶのは5件までで、残りは rate_limited にする', async () => {
    givenToken();
    givenUser();
    const compare = vi.spyOn(bcrypt, 'compare');

    const responses = await Promise.all(
      Array.from({ length: 6 }, () => post({ token: 'token-1', password: OTHER_PASSWORD })),
    );

    expect(responses.map(location).sort()).toEqual([
      errorPage('rate_limited'),
      ...Array(5).fill(SAME_PAGE),
    ]);
    expect(compare).toHaveBeenCalledTimes(5);
  });

  it('token に記号があっても、同じ画面へ戻す URL で同じ token に戻る', async () => {
    const token = 'a+b&c=d#e';
    givenToken(token);
    givenUser();

    const url = new URL(
      location(await post({ token, password: OTHER_PASSWORD })) ?? '',
      'https://app.test',
    );

    expect(url.pathname).toBe('/auth/verify-email');
    expect([...url.searchParams]).toEqual([
      ['token', token],
      ['error', 'password'],
    ]);
    expect(url.hash).toBe('');
  });

  it('パスワードの照合で想定外の例外が起きたら、server_error にしてリンクを残し、枠を返す', async () => {
    givenToken();
    givenUser();
    const error = new Error('boom');
    vi.spyOn(bcrypt, 'compare').mockRejectedValueOnce(error as never);

    expect(location(await post({ token: 'token-1', password: PASSWORD }))).toBe(
      errorPage('server_error'),
    );
    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [{ err: error }, 'Email verification error'],
    ]);
    expect(prisma.users.updateMany).not.toHaveBeenCalled();
    expect(prisma.verification_tokens.delete).not.toHaveBeenCalled();
    expect(usedLoginSlots()).toEqual([]);
  });
});
