import { NextRequest } from 'next/server';
import NextAuth, { customFetch } from 'next-auth';
import { encode } from 'next-auth/jwt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { jwtCallback } from './callbacks/jwtCallback';
import { sessionCallback } from './callbacks/sessionCallback';
import { signInCallback } from './callbacks/signInCallback';
import { baseAuthConfig } from './config';

// Google のログインとセッションの読み取りを、Auth.js（実物）に通す。差し替えるのは DB と Google への通信だけ。
// 守る状態（#482 の3）: DB 障害を「登録時の方法で」と案内しない。旧トークンの Cookie を消さない。
// 期待値: docs/reference/api-error-handling.md「DB を使う入口」の7〜9
vi.mock('@/lib/prisma', () => ({
  default: { users: { findUnique: vi.fn() }, identities: { findUnique: vi.fn() } },
}));

const SECRET = 'test-only';
const COOKIE = 'authjs.session-token';

const run = (path: string, headers?: Record<string, string>) =>
  NextAuth({
    ...baseAuthConfig,
    secret: SECRET,
    trustHost: true,
    basePath: '/api/auth',
    logger: { error: () => undefined },
    callbacks: {
      ...baseAuthConfig.callbacks,
      signIn: signInCallback,
      jwt: jwtCallback,
      session: sessionCallback,
    },
    providers: [
      {
        id: 'google',
        name: 'Google',
        type: 'oauth',
        clientId: 'id',
        clientSecret: 'secret',
        checks: ['none'],
        authorization: 'https://google.test/auth',
        token: 'https://google.test/token',
        userinfo: 'https://google.test/userinfo',
        [customFetch]: async (url: string | URL | Request) =>
          Response.json(
            String(url).endsWith('/token')
              ? { access_token: 'a', token_type: 'bearer' }
              : { sub: 'google-1', email: 'owner@example.com', email_verified: true },
          ),
        profile: (p) => ({ id: p.sub as string, email: p.email as string }),
      },
    ],
  }).handlers.GET(new NextRequest(`http://localhost/api/auth/${path}`, { headers }));

const dbDown = () =>
  new Prisma.PrismaClientKnownRequestError("Can't reach database server", {
    code: 'P1001',
    clientVersion: 'test',
  });

beforeEach(() => {
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.resetAllMocks());

describe('Google ログインと DB 障害（Auth.js を通す）', () => {
  it.each([
    ['DB 障害', dbDown],
    ['想定外の例外', () => new Error('bug')],
  ])('%sなら /login?error=Configuration に戻し、セッションを作らない', async (_name, failure) => {
    vi.mocked(prisma.users.findUnique).mockRejectedValue(failure());

    const response = await run('callback/google?code=c');

    expect(response.headers.get('location')).toBe('http://localhost/login?error=Configuration');
    expect(response.headers.getSetCookie().join()).not.toContain(`${COOKIE}=`);
  });

  // 次の3件は、別のエージェントの提案（反証テスト。testing-policy.md 7節）
  const givenVerifiedUser = (identityUserId: string) => {
    vi.mocked(prisma.users.findUnique).mockResolvedValueOnce({
      id: 'u1',
      email_verified_at: new Date(),
    } as never);
    vi.mocked(prisma.identities.findUnique).mockResolvedValue({
      user_id: identityUserId,
    } as never);
  };
  const legacyCookie = async () => ({
    cookie: `${COOKIE}=${await encode({
      token: { email: 'owner@example.com', id: 'legacy-id' },
      secret: SECRET,
      salt: COOKIE,
    })}`,
  });

  it('ログイン直後の ID の照会だけが DB 障害でも、Configuration に戻し、セッションを作らない', async () => {
    givenVerifiedUser('u1');
    vi.mocked(prisma.users.findUnique).mockRejectedValue(dbDown());

    const response = await run('callback/google?code=c');

    expect(response.headers.get('location')).toBe('http://localhost/login?error=Configuration');
    expect(response.headers.getSetCookie().join()).not.toContain(`${COOKIE}=`);
  });

  it('拒否と決めた経路は AccessDenied のままで、error ログを出さない', async () => {
    givenVerifiedUser('other');

    const response = await run('callback/google?code=c');

    expect(response.headers.get('location')).toBe('http://localhost/login?error=AccessDenied');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('旧トークンの引き直しが DB 障害でない例外なら、今までどおり Cookie を消す', async () => {
    vi.mocked(prisma.users.findUnique).mockRejectedValue(new Error('column does not exist'));

    const response = await run('session', await legacyCookie());

    expect(response.headers.getSetCookie().join()).toMatch(new RegExp(`${COOKIE}=;`));
  });

  it('旧トークンのセッション読み取りが DB 障害でも、Cookie を消さず、id は空にする', async () => {
    vi.mocked(prisma.users.findUnique).mockRejectedValue(dbDown());

    const response = await run('session', await legacyCookie());

    await expect(response.json()).resolves.toMatchObject({ user: { id: '' } });
    // 消すときは「name=;」。作り直した Cookie は値が入る
    expect(response.headers.getSetCookie().join()).toMatch(new RegExp(`${COOKIE}=[^;]`));
  });
});
