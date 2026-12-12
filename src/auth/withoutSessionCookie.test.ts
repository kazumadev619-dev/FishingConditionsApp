import { describe, expect, it } from 'vitest';
import { withoutSessionCookie } from './withoutSessionCookie';

// 守る状態（#553）: ログアウトのあとに届いた応答で、セッション Cookie が書き戻らない。
// 期待値: docs/reference/authentication.md「5. ログアウト」（ログアウトしたら、そのブラウザは未ログインになる）。
// 書き戻しを止めるため、値のあるセッション Cookie の Set-Cookie だけを応答から除く。
// 削除の Set-Cookie（無効なトークンを消す指示）は残す。残さないと、壊れたトークンが期限まで居座る。

function responseWith(cookies: string[]): Response {
  const headers = new Headers({ 'x-keep': '1' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response('body', { status: 200, headers });
}

const REISSUE = [
  ['通常の名前', 'authjs.session-token=VALUE; Path=/; HttpOnly; SameSite=Lax'],
  ['__Secure- 付き（HTTPS）', '__Secure-authjs.session-token=VALUE; Path=/; HttpOnly; Secure'],
  ['分割された Cookie（.0）', 'authjs.session-token.0=VALUE; Path=/; HttpOnly'],
  ['__Secure- 付きの分割（.12）', '__Secure-authjs.session-token.12=VALUE; Path=/; Secure'],
] as const;

describe('withoutSessionCookie', () => {
  it.each(REISSUE)('値のあるセッション Cookie の再発行は除く: %s', (_n, cookie) => {
    const result = withoutSessionCookie(responseWith([cookie]));

    expect(result.headers.getSetCookie()).toEqual([]);
  });

  it.each([
    ['値が空', 'authjs.session-token=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT'],
    ['値が空（__Secure-）', '__Secure-authjs.session-token=; Path=/; Max-Age=0; Secure'],
    ['値が空で、期限の指定が無い', 'authjs.session-token=; Path=/'],
    ['値が空（分割）', 'authjs.session-token.1=; Path=/; Max-Age=0'],
    ['値があっても Max-Age=0', 'authjs.session-token=VALUE; Path=/; Max-Age=0'],
    [
      '値があっても過去の Expires',
      '__Secure-authjs.session-token=VALUE; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    ],
  ])('削除の Set-Cookie は残す: %s', (_n, cookie) => {
    const result = withoutSessionCookie(responseWith([cookie]));

    expect(result.headers.getSetCookie()).toEqual([cookie]);
  });

  it('セッション以外の Cookie（CSRF、callbackUrl）は残す', () => {
    const others = [
      'authjs.csrf-token=A; Path=/; HttpOnly',
      '__Host-authjs.csrf-token=A; Path=/; Secure',
      'authjs.callback-url=B; Path=/',
      'authjs.session-token-other=C; Path=/',
      'x-authjs.session-token=D; Path=/',
    ];
    const result = withoutSessionCookie(responseWith(others));

    expect(result.headers.getSetCookie()).toEqual(others);
  });

  it('混在していたら、再発行だけを除き、削除と他の Cookie は順序を保って残す', () => {
    const del = 'authjs.session-token.1=; Path=/; Max-Age=0';
    const other = 'authjs.csrf-token=A; Path=/';
    const result = withoutSessionCookie(responseWith([REISSUE[0][1], del, REISSUE[2][1], other]));

    expect(result.headers.getSetCookie()).toEqual([del, other]);
  });

  it('ステータス、本文、他のヘッダは変えない', async () => {
    const original = new Response('{"a":1}', {
      status: 307,
      headers: { location: 'https://app.test/dashboard', 'Set-Cookie': REISSUE[0][1] },
    });
    const result = withoutSessionCookie(original);

    expect(result.status).toBe(307);
    expect(result.headers.get('location')).toBe('https://app.test/dashboard');
    await expect(result.text()).resolves.toBe('{"a":1}');
  });

  it('Set-Cookie が無い応答は、そのまま通す', () => {
    const result = withoutSessionCookie(new Response(null, { status: 204 }));

    expect(result.status).toBe(204);
    expect(result.headers.getSetCookie()).toEqual([]);
  });
});

// 読めない Expires は、削除かどうか決められない。削除の指示を落とすより、再発行を通す方が危ういので、再発行として除く
it('Expires が日付として読めない値のセッション Cookie は、再発行として除く', () => {
  const result = withoutSessionCookie(
    responseWith(['authjs.session-token=VALUE; Path=/; Expires=not-a-date']),
  );

  expect(result.headers.getSetCookie()).toEqual([]);
});
