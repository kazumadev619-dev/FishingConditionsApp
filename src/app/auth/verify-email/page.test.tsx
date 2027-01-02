import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import VerifyEmailPage from './page';

const open = async (params: { token?: string; error?: string }) =>
  renderToStaticMarkup(await VerifyEmailPage({ searchParams: Promise.resolve(params) }));

describe('メール確認ページ', () => {
  it('トークンを確認 API へ POST するフォームを出す', async () => {
    const page = await VerifyEmailPage({ searchParams: Promise.resolve({ token: 'token-1' }) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain('method="post"');
    expect(html).toContain('action="/api/auth/verify-email"');
    expect(html).toMatch(/name="token"[^>]*value="token-1"/);
  });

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

// 反証テスト（実装者とは別のモデルのエージェント Antigravity が提案し、実装者が既存のテストとの重なりを除いて取り込んだ）
// 期待値: docs/reference/authentication.md「1. ユーザー登録」（上限128文字、違うときの戻り先、未確認の登録を消す時期）、
// 「4. Google OAuth認証」の7（未確認の登録があっても Google でログインできる）
describe('反証: メール確認ページのパスワード欄と案内', () => {
  it('パスワード欄は label と id で結び付き、上限128文字で必須', async () => {
    const html = await open({ token: 'token-1' });
    const label = html.match(/<label[^>]*>パスワード<\/label>/)?.[0];
    const input = html.match(/<input[^>]*name="password"[^>]*>/)?.[0];

    expect(label).toMatch(/\bfor="password"/);
    expect(input).toMatch(/\bid="password"/);
    expect(input).toMatch(/\bmaxlength="128"/i);
    expect(input).toMatch(/\brequired\b/);
  });

  it.each(['unknown', 'rate_limited'])(
    'error が password 以外の値（%s）なら、案内を出さない',
    async (error) => {
      const html = await open({ token: 'token-1', error });

      expect(html).not.toContain('role="alert"');
      expect(html).not.toContain('登録したときのパスワードと違います');
    },
  );

  it('error=password なら、次にできることまで role="alert" の中に出す', async () => {
    const html = await open({ token: 'token-1', error: 'password' });
    const alert = html.match(/<div[^>]*role="alert"[^>]*>[\s\S]*?<\/div>/)?.[0];

    expect(alert).toContain('登録したときのパスワードと違います。');
    expect(alert).toContain('登録した覚えがない場合は、何もしなくて大丈夫です。');
    expect(alert).toContain(
      '分からないときは、Google でログインするか、登録から7日たったあとに登録し直してください。',
    );
  });
});
