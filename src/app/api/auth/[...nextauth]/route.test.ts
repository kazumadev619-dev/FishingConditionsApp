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

// 期待値: docs/reference/api-error-handling.md「エラーの分類と扱い」の本文の大きさ（4,096 バイトまで。超えたら 413）
describe('POST /api/auth/*（本文の大きさ）', () => {
  const LIMIT = 4096;
  const FORM = 'application/x-www-form-urlencoded';
  const URL_WITH_QUERY = 'https://app.test/api/auth/signin/google?prompt=x';
  const send = (body?: BodyInit, headers?: Record<string, string>) =>
    POST(
      new NextRequest(URL_WITH_QUERY, {
        method: 'POST',
        headers: { 'content-type': FORM, cookie: 'a=1; b=2', ...headers },
        body,
        duplex: 'half', // ReadableStream を渡すときに要る
      } as unknown as ConstructorParameters<typeof NextRequest>[1]),
    );
  const formOfBytes = (n: number) => 'pad='.padEnd(n, 'a');
  /** ライブラリに渡った要求 */
  const passed = () => handlers.POST.mock.calls[0][0] as NextRequest;

  beforeEach(() => {
    handlers.POST.mockResolvedValue(upstream());
  });

  it.each([
    ['上限を1バイト超える本文', () => send(formOfBytes(LIMIT + 1))],
    [
      'Content-Length が実際より小さい本文',
      () => send(formOfBytes(LIMIT + 1), { 'content-length': '10' }),
    ],
    [
      'Content-Length が無く、小分けに届く本文',
      () => send(new Blob([formOfBytes(LIMIT), 'a']).stream()),
    ],
  ])('%sは 413 で、ライブラリに渡さない', async (_name, request) => {
    const response = await request();

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: 'Payload too large' });
    expect(handlers.POST).not.toHaveBeenCalled();
  });

  it('上限ちょうどの本文は、そのまま渡す', async () => {
    expect((await send(formOfBytes(LIMIT))).status).toBe(200);
    await expect(passed().text()).resolves.toBe(formOfBytes(LIMIT));
  });

  it.each([
    ['フォーム', FORM, 'csrfToken=t&callbackUrl=%2Fdashboard&name=%E6%B5%B7+a'],
    ['JSON', 'application/json', '{"csrfToken":"t","data":{"name":"海"}}'],
  ])('%sの本文は、URL・メソッド・ヘッダー・Cookie とともに変えずに渡す', async (_n, type, body) => {
    await send(body, { 'content-type': type, 'x-auth-return-redirect': '1' });

    const request = passed();
    expect(request.url).toBe(URL_WITH_QUERY);
    expect(request.method).toBe('POST');
    expect(Object.fromEntries(request.headers)).toEqual({
      'content-type': type,
      cookie: 'a=1; b=2',
      'x-auth-return-redirect': '1',
    });
    expect(request.cookies.get('b')?.value).toBe('2');
    await expect(request.text()).resolves.toBe(body);
  });

  it.each([
    ['本文が無い', undefined],
    ['空の本文が届いた', ''],
  ])('%s要求は、本文なしとして渡す', async (_name, body) => {
    expect((await send(body)).status).toBe(200);
    expect(passed().body).toBeNull();
  });
});
