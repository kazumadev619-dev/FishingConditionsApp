/**
 * 実 Auth.js を通す反証テスト（#553）
 *
 * 提案: merge-readiness の判定役（Claude Opus 5.5。実装者とは別のエージェント）。取り込み: 実装者。
 * 守る状態: 本物の Auth.js が返す Set-Cookie（再発行・削除・分割）で、再発行だけが除かれ、削除は残る。
 * 単体テスト（withoutSessionCookie.test.ts）は手書きの Set-Cookie で確かめているので、
 * Auth.js の出力形式が変わっても気づけるよう、ここでは本物の handlers と proxy を通す。
 * 期待値: docs/reference/authentication.md「5. ログアウト」
 */
import { NextRequest } from 'next/server';
import { encode } from 'next-auth/jwt';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// next-auth は import 時の AUTH_SECRET を設定へ焼き付けるので、import より前に置く
const { SECRET } = vi.hoisted(() => {
  const s = `test-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  process.env.AUTH_SECRET = s;
  process.env.AUTH_GOOGLE_ID = 'dummy';
  process.env.AUTH_GOOGLE_SECRET = 'dummy';
  process.env.AUTH_TRUST_HOST = 'true';
  return { SECRET: s };
});

const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ default: { users: { findUnique } } }));

import { GET, POST } from '@/app/api/auth/[...nextauth]/route';
import proxy from '@/proxy';

const ORIGIN = 'https://app.test';
const NAME = '__Secure-authjs.session-token';
const UUID = '11111111-1111-4111-8111-111111111111';
const DELETION = /^__Secure-authjs\.session-token(\.\d+)?=;.*Max-Age=0/;

const tok = (t: Record<string, unknown>) => encode({ token: t, secret: SECRET, salt: NAME });
const sess = (c: string[]) => c.filter((x) => x.includes('session-token'));

function req(
  path: string,
  cookies: Record<string, string>,
  init: ConstructorParameters<typeof NextRequest>[1] = {},
) {
  const cookie = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  const headers = new Headers(init.headers);
  if (cookie) headers.set('cookie', cookie);
  return new NextRequest(`${ORIGIN}${path}`, { ...init, headers });
}

/** Auth.js が1つの Cookie に収めず、2つに分割する大きさのトークン */
async function chunkedCookies() {
  const t = await tok({ id: UUID, email: 'a@example.com', sub: UUID, name: 'x'.repeat(5000) });
  return { [`${NAME}.0`]: t.slice(0, 3933), [`${NAME}.1`]: t.slice(3933) };
}

beforeEach(() => findUnique.mockReset());

describe('実 Auth.js の /api/auth/session', () => {
  it('有効なトークン: 本文はユーザーで、値のある再発行は付かない', async () => {
    const t = await tok({ id: UUID, email: 'a@example.com', sub: UUID });
    const res = await GET(req('/api/auth/session', { [NAME]: t }));

    expect((await res.json()).user.email).toBe('a@example.com');
    expect(sess(res.headers.getSetCookie())).toEqual([]);
  });

  it('読めないトークン: 削除の Set-Cookie が残る', async () => {
    const res = await GET(req('/api/auth/session', { [NAME]: 'broken' }));
    const c = sess(res.headers.getSetCookie());

    expect(c).toHaveLength(1);
    expect(c[0]).toMatch(DELETION);
  });

  it('id が空の古いトークン: 要求のたびに DB で引き直し、本文の id は埋まる（#375・#482）', async () => {
    findUnique.mockResolvedValue({ id: UUID });
    const t = await tok({ id: '', email: 'a@example.com', sub: 'x' });
    for (let i = 0; i < 2; i++) {
      const res = await GET(req('/api/auth/session', { [NAME]: t }));

      expect((await res.json()).user.id).toBe(UUID);
      expect(sess(res.headers.getSetCookie())).toEqual([]);
    }
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it('分割された大きいトークン（分割の数が同じ）: 再発行も削除も返らない', async () => {
    const res = await GET(req('/api/auth/session', await chunkedCookies()));

    expect((await res.json()).user.email).toBe('a@example.com');
    expect(sess(res.headers.getSetCookie())).toEqual([]);
  });

  // 分割の数が変わる応答（分割あり→なし）では、古い分割の削除だけが残り、新しい値は除かれる。
  // その要求でログアウトした状態になる（安全な側に倒れる）。トークンが約 3.9KB の境目をまたぐときだけ起きる
  it('分割の数が変わる（分割→分割なし）: 値のある Cookie は返さず、削除だけが残る', async () => {
    const t = await tok({ id: UUID, email: 'a@example.com', sub: UUID });
    const cookies = { [`${NAME}.0`]: t.slice(0, 50), [`${NAME}.1`]: t.slice(50) };
    const out = sess((await GET(req('/api/auth/session', cookies))).headers.getSetCookie());

    expect(out.length).toBeGreaterThan(0);
    for (const cookie of out) expect(cookie).toMatch(DELETION);
  });

  it('ログアウト（POST /api/auth/signout）: セッション Cookie の削除が返る', async () => {
    const t = await tok({ id: UUID, email: 'a@example.com', sub: UUID });
    const csrfRes = await GET(req('/api/auth/csrf', {}));
    const { csrfToken } = await csrfRes.json();
    const csrfCookie = csrfRes.headers.getSetCookie().find((x) => x.includes('csrf-token')) ?? '';
    const pair = csrfCookie.split(';')[0] ?? '';
    const cn = pair.slice(0, pair.indexOf('='));
    const cv = pair.slice(pair.indexOf('=') + 1);
    const res = await POST(
      req(
        '/api/auth/signout',
        { [NAME]: t, [cn]: cv },
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ csrfToken, callbackUrl: '/login' }).toString(),
        },
      ),
    );

    expect(sess(res.headers.getSetCookie()).some((x) => DELETION.test(x))).toBe(true);
  });
});

describe('実 Auth.js の proxy', () => {
  it('分割された有効トークンでページを開く: 通過し、再発行は付かない', async () => {
    const res = await proxy(req('/dashboard', await chunkedCookies()));

    expect(res.headers.get('x-middleware-next')).toBe('1');
    expect(sess(res.headers.getSetCookie())).toEqual([]);
  });
});
