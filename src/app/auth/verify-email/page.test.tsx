import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import VerifyEmailPage from './page';

describe('メール確認ページ', () => {
  it('トークンを確認 API へ POST するフォームを出す', async () => {
    const page = await VerifyEmailPage({ searchParams: Promise.resolve({ token: 'token-1' }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain('method="post"');
    expect(html).toContain('action="/api/auth/verify-email"');
    expect(html).toMatch(/name="token"[^>]*value="token-1"/);
  });

  const open = async (params: { token?: string; error?: string }) =>
    renderToStaticMarkup(await VerifyEmailPage({ searchParams: Promise.resolve(params) }));

  // 期待値: docs/reference/authentication.md「1. ユーザー登録」
  it('登録したときのパスワードの欄を出し、はじめは誤りの案内を出さない', async () => {
    const html = await open({ token: 'token-1' });
    const input = html.match(/<input[^>]*name="password"[^>]*>/)?.[0];

    expect(input).toContain('type="password"');
    expect(input).toMatch(/autocomplete="current-password"/i);
    expect(html).toContain('登録したときのパスワード');
    expect(html).not.toContain('role="alert"');
    expect(input).not.toMatch(/aria-invalid=|aria-describedby=/);
  });

  it('パスワードが違ったときは、入れ直せるフォームと案内を出す', async () => {
    const html = await open({ token: 'token-1', error: 'password' });

    expect(html).toMatch(/role="alert"[^>]*><p>登録したときのパスワードと違います/);
    expect(html).toMatch(/name="token"[^>]*value="token-1"/);
  });

  it('パスワードが違ったときだけ、欄を誤りとして示し、案内と結び付ける', async () => {
    const html = await open({ token: 'token-1', error: 'password' });
    const input = html.match(/<input[^>]*name="password"[^>]*>/)?.[0];
    const alertId = html.match(/<[^>]*role="alert"[^>]*>/)?.[0].match(/\bid="([^"]+)"/)?.[1];

    expect(input).toContain('aria-invalid="true"');
    expect(alertId).toBeTruthy();
    expect(input).toContain(`aria-describedby="${alertId}"`);
  });
});
