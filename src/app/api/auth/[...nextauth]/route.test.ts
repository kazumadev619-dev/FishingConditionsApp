import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// 守る状態（#553）: /api/auth/session の応答で、セッション Cookie が書き戻らない。
// この経路は proxy.ts を通らない（matcher が api/auth を除外している）。SessionProvider の取得、
// タブの復帰、別タブからの通知で呼ばれるので、ログアウトのあとに応答が届きうる。
// 一方、ログイン・ログアウト・コールバックは、セッション Cookie を発行・削除するのが仕事なので触らない。
// 期待値: docs/reference/authentication.md「5. ログアウト」

const { handlers } = vi.hoisted(() => ({
  handlers: { GET: vi.fn(), POST: vi.fn() },
}));
vi.mock('@/auth', () => ({ handlers }));

import { GET, POST } from './route';

const REISSUE = '__Secure-authjs.session-token=VALUE; Path=/; HttpOnly; Secure';
const DELETE = '__Secure-authjs.session-token=; Path=/; Max-Age=0; Secure';

function upstream(...cookies: string[]): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response('{"user":null}', { headers });
}

const req = (path: string, method: 'GET' | 'POST') =>
  new NextRequest(`https://app.test${path}`, { method });

beforeEach(() => {
  handlers.GET.mockReset();
  handlers.POST.mockReset();
});

describe.each([
  ['GET', GET, () => handlers.GET],
  ['POST', POST, () => handlers.POST],
] as const)('%s /api/auth/session', (method, handler, upstreamMock) => {
  it('セッション Cookie の再発行は付けず、本文は変えない', async () => {
    upstreamMock().mockResolvedValue(upstream(REISSUE));

    const res = await handler(req('/api/auth/session', method));

    expect(res.headers.getSetCookie()).toEqual([]);
    await expect(res.json()).resolves.toEqual({ user: null });
  });

  it('無効なトークンの削除の Set-Cookie は残す', async () => {
    upstreamMock().mockResolvedValue(upstream(DELETE));

    const res = await handler(req('/api/auth/session', method));

    expect(res.headers.getSetCookie()).toEqual([DELETE]);
  });

  it.each(['/api/auth/callback/credentials', '/api/auth/signout', '/api/auth/callback/google'])(
    '%s は Set-Cookie をそのまま通す（ログイン・ログアウトの仕事）',
    async (path) => {
      upstreamMock().mockResolvedValue(upstream(REISSUE));

      const res = await handler(req(path, method));

      expect(res.headers.getSetCookie()).toEqual([REISSUE]);
    },
  );
});
