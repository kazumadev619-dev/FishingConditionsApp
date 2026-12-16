import { useSearchParams } from 'next/navigation';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import VerificationErrorPage from './page';

vi.mock('next/navigation', () => ({ useSearchParams: vi.fn() }));

const openWith = (query: string) => {
  vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams(query) as never);
  return renderToStaticMarkup(<VerificationErrorPage />);
};

// 主ボタンは先頭の <a>。副ボタンは outline なので区別できる
const primaryHref = (html: string) => html.match(/<a[^>]*href="([^"]+)"/)?.[1];

describe('メール確認の失敗ページ', () => {
  it.each(['invalid_token', 'missing_token', 'unavailable', 'rate_limited'])(
    '%s では登録済みの人が多いので、ログインを主ボタンにする',
    (error) => {
      expect(primaryHref(openWith(`error=${error}`))).toBe('/login');
    },
  );

  it.each(['user_not_found', 'server_error', 'unknown_value', 'invalid_token_x', ''])(
    '「%s」では新規登録を主ボタンのままにする（token の完全一致だけがログイン優先）',
    (error) => {
      expect(primaryHref(openWith(`error=${error}`))).toBe('/register');
    },
  );

  it('unavailable では、時間をおいてリンクを開き直すよう案内する', () => {
    const html = openWith('error=unavailable');

    expect(html).toContain('一時的に利用できません');
    expect(html).toContain('時間をおいてリンクを開き直してください。');
  });

  it('rate_limited では、時間をおいてリンクを開き直すよう案内する', () => {
    const html = openWith('error=rate_limited');

    expect(html).toContain('試行回数が上限に達しました');
    expect(html).toContain('時間をおいてリンクを開き直してください。');
  });

  it.each(['__proto__', 'constructor', 'toString', 'unknown_value'])(
    '「%s」ではサーバーエラーの見出しと説明を出す',
    (error) => {
      const html = openWith(`error=${error}`);

      expect(html).toContain('サーバーエラー');
      expect(html).toContain('サーバーでエラーが発生しました。時間をおいて再度お試しください。');
    },
  );
});
