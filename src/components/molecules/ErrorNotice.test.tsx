import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { Button } from '@/components/ui/button';
import { ErrorNotice } from './ErrorNotice';

// #583 の 39-1〜39-3: 文・番号・再試行を渡された分だけ出す。node 環境で DOM が無いので、
// 見た目は静的 HTML、押す操作は返す要素の onClick を呼んで確かめる
const variants = ['action', 'section', 'page'] as const;

function findButton(node: ReactNode): ReactElement<{ onClick: () => void }> | null {
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  if (node.type === Button) return node as ReactElement<{ onClick: () => void }>;
  for (const child of Children.toArray(node.props.children)) {
    const found = findButton(child);
    if (found) return found;
  }
  return null;
}

describe('ErrorNotice', () => {
  it.each(variants)('%s: 文だけなら、番号と再試行は出ない', (variant) => {
    const html = renderToStaticMarkup(
      <ErrorNotice variant={variant} message="見つかりませんでした。" />,
    );

    expect(html).toContain('見つかりませんでした。');
    expect(html).not.toContain('お問い合わせ番号');
    expect(html).not.toContain('再試行');
  });

  it.each(variants)('%s: 番号を渡すと「お問い合わせ番号: …」が出る', (variant) => {
    const html = renderToStaticMarkup(
      <ErrorNotice
        variant={variant}
        message="サーバーで問題が発生しました。"
        reference="abc-123"
      />,
    );

    expect(html).toContain('お問い合わせ番号: <code');
    expect(html).toContain('abc-123');
    expect(html).not.toContain('再試行');
  });

  it.each(variants)('%s: 再試行の処理があるときだけ、「再試行」のボタンが出る', (variant) => {
    const html = renderToStaticMarkup(
      <ErrorNotice variant={variant} message="通信できませんでした。" onRetry={() => {}} />,
    );

    expect(html).toMatch(/<button[^>]*type="button"[^>]*>再試行<\/button>/);
    expect(html).not.toContain('お問い合わせ番号');
  });

  it('再試行を押すと、渡した処理が呼ばれる', () => {
    const onRetry = vi.fn();
    const button = findButton(ErrorNotice({ variant: 'section', message: 'x', onRetry }));

    expect(onRetry).not.toHaveBeenCalled();
    button?.props.onClick();

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it.each(variants)(
    '%s: 読み上げで失敗が伝わる（role="alert"）。印の絵は読み上げない',
    (variant) => {
      const html = renderToStaticMarkup(<ErrorNotice variant={variant} message="失敗" />);

      expect(html).toMatch(/^<div role="alert"/);
      expect(html).toContain('aria-hidden="true"');
    },
  );
});
