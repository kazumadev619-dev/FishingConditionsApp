/**
 * 応答から、値のあるセッション Cookie の Set-Cookie（再発行）を除く（#553）。
 *
 * Auth.js（JWT）は、有効なセッション Cookie の付いた要求でセッションを読むたびに、
 * 期限を延ばしたセッション Cookie を再発行する。その応答がログアウトのあとに届くと、
 * ブラウザは未ログインからログイン済みに戻る。再発行を返さなければ、戻らない。
 *
 * 代わりに、セッションはログインから `maxAge`（7日）で切れ、使っても延びない。
 *
 * 除くのは「セッション Cookie（`__Secure-` 付き、分割の `.N` を含む）で、値があり、
 * 削除の指示でないもの」だけ。次は残す。
 * - 削除の Set-Cookie（値が空、`Max-Age` が 0 以下、過去の `Expires`）。
 *   読めないトークンを消す指示で、落とすと壊れたトークンが期限まで居座る
 * - セッション以外の Cookie（CSRF、callbackUrl など）
 *
 * ログイン・ログアウト・OAuth のコールバックの応答には使わない。セッション Cookie を
 * 発行・削除するのが、その応答の仕事。
 */
const SESSION_COOKIE_NAME = /^(?:__Secure-)?authjs\.session-token(?:\.\d+)?$/;

function isSessionReissue(setCookie: string): boolean {
  const [pair = '', ...attributes] = setCookie.split(';');
  const eq = pair.indexOf('=');
  if (eq < 0) return false;
  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  if (!SESSION_COOKIE_NAME.test(name) || value === '') return false;

  for (const attribute of attributes) {
    const [key = '', ...rest] = attribute.split('=');
    const attr = rest.join('=').trim();
    switch (key.trim().toLowerCase()) {
      case 'max-age':
        if (Number(attr) <= 0) return false;
        break;
      case 'expires': {
        const at = Date.parse(attr);
        if (!Number.isNaN(at) && at <= Date.now()) return false;
        break;
      }
    }
  }
  return true;
}

export function withoutSessionCookie(response: Response): Response {
  const setCookies = response.headers.getSetCookie();
  if (!setCookies.some(isSessionReissue)) return response;

  const headers = new Headers(response.headers);
  headers.delete('Set-Cookie');
  for (const cookie of setCookies) {
    if (!isSessionReissue(cookie)) headers.append('Set-Cookie', cookie);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
