import { Auth } from '@auth/core';
import { afterEach, expect, it, vi } from 'vitest';
import { googleProvider } from './google';

// 守る状態（#554）: Google ログインは、ログイン済みのブラウザでも毎回アカウントの選択画面を出す。
// 期待値: docs/reference/authentication.md「4. Google OAuth認証」の2
// 実際に Google へ送る認可 URL を、Auth.js の signin 処理から取り出して確かめる
afterEach(() => vi.unstubAllGlobals());

it('Google の認可の要求に prompt=select_account が付く', async () => {
  // Auth.js は認可 URL を discovery で取りに行く。外へ通信しないよう、その応答だけをスタブにする
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        issuer: 'https://accounts.google.com',
        authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
        token_endpoint: 'https://oauth2.googleapis.com/token',
        userinfo_endpoint: 'https://openidconnect.googleapis.com/v1/userinfo',
      }),
    ),
  );
  const csrf = 'test-csrf-token';
  const res = await Auth(
    new Request('https://app.test/api/auth/signin/google', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `__Host-authjs.csrf-token=${csrf}%7C${await sha256(`${csrf}test-secret`)}`,
      },
      body: new URLSearchParams({ csrfToken: csrf, callbackUrl: '/dashboard' }),
    }),
    {
      providers: [googleProvider],
      secret: 'test-secret',
      trustHost: true,
      basePath: '/api/auth',
    },
  );

  const location = res.headers.get('location');
  expect(location).toContain('accounts.google.com');
  const url = new URL(location as string);
  expect(url.searchParams.get('prompt')).toBe('select_account');
  // 既定の scope などを上書きしていない
  expect(url.searchParams.get('scope')).toContain('openid');
});

async function sha256(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}
