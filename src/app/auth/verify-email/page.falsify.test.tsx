// 反証テスト（実装者とは別のモデルのエージェント Antigravity が提案し、実装者が既存のテストとの重なりを除いて取り込んだ）
// 期待値: docs/reference/authentication.md「1. ユーザー登録」（上限128文字、違うときの戻り先、未確認の登録を消す時期）、
// 「4. Google OAuth認証」の7（未確認の登録があっても Google でログインできる）
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import VerifyEmailPage from './page';

const open = async (params: { token?: string; error?: string }) =>
  renderToStaticMarkup(await VerifyEmailPage({ searchParams: Promise.resolve(params) }));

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
