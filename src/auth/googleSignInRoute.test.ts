import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { ORIGIN } = vi.hoisted(() => {
  process.env.AUTH_SECRET = 'test-only-secret-for-google-signin';
  process.env.AUTH_GOOGLE_ID = 'test-google-client-id';
  process.env.AUTH_GOOGLE_SECRET = 'test-google-client-secret';
  process.env.AUTH_TRUST_HOST = 'true';
  return { ORIGIN: 'https://app.test' };
});

vi.mock('@/lib/prisma', () => ({ default: {} }));

import { GET, POST } from '@/app/api/auth/[...nextauth]/route';

// 守る状態（#554）: Google ログインは、ログイン済みのブラウザでも毎回アカウントの選択画面を出す。
// 実ルート（route → src/auth/index.ts → providers/google.ts）に、next-auth/react と同じ
// X-Auth-Return-Redirect 付きの POST /api/auth/signin/google を送り、Google への認可 URL を見る。
// 期待値: docs/reference/authentication.md「4. Google OAuth認証」の2
// 反証テストの案は別エージェント（Gemini）。scope は、プロフィールとメール（email_verified）を
// signInCallback が使うので、openid・profile・email が欠けないことも守る
const DISCOVERY_URL = 'https://accounts.google.com/.well-known/openid-configuration';
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';

beforeEach(() => {
  // Auth.js は認可 URL を discovery で取りに行く。外へ通信しないよう、その応答だけをスタブにする
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === DISCOVERY_URL) {
        return Response.json({
          issuer: 'https://accounts.google.com',
          authorization_endpoint: AUTH_ENDPOINT,
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

it('Google の認可の要求に prompt=select_account と既定の scope が付く', async () => {
  const csrfRes = await GET(new NextRequest(`${ORIGIN}/api/auth/csrf`));
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
  const csrfCookie =
    csrfRes.headers
      .getSetCookie()
      .find((c) => c.includes('csrf-token'))
      ?.split(';')[0] ?? '';

  const res = await POST(
    new NextRequest(`${ORIGIN}/api/auth/signin/google`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: csrfCookie,
        'X-Auth-Return-Redirect': '1',
      },
      body: new URLSearchParams({ csrfToken, callbackUrl: '/dashboard' }).toString(),
    }),
  );

  const { url } = (await res.json()) as { url: string };
  const authUrl = new URL(url);
  expect(`${authUrl.origin}${authUrl.pathname}`).toBe(AUTH_ENDPOINT);
  expect(authUrl.searchParams.get('prompt')).toBe('select_account');
  const scopes = new Set((authUrl.searchParams.get('scope') ?? '').split(' '));
  expect([...scopes]).toEqual(expect.arrayContaining(['openid', 'profile', 'email']));
});
