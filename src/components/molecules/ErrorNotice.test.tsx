import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { ErrorNotice } from './ErrorNotice';

// 押す操作を確かめるため、Button が受け取った props を控える（描画は本物の Button のまま）
const pressed = vi.hoisted(() => ({ props: null as null | ComponentProps<'button'> }));
vi.mock('@/components/ui/button', async () => {
  const actual =
    await vi.importActual<typeof import('@/components/ui/button')>('@/components/ui/button');
  return {
    ...actual,
    Button: (props: ComponentProps<typeof actual.Button>) => {
      pressed.props = props;
      return actual.Button(props);
    },
  };
});

// #583 の 39-1〜39-3: 文・番号・再試行を渡された分だけ出す。node 環境で DOM が無いので、
// 見た目は静的 HTML で確かめる
const variants = ['action', 'section', 'page'] as const;
const render = (
  p: Partial<ComponentProps<typeof ErrorNotice>> & { variant: (typeof variants)[number] },
) => renderToStaticMarkup(<ErrorNotice message="通信できませんでした。" {...p} />);

// role="alert" の要素の中身（絵と、aria-hidden の要素を除いた、読み上げられる部分）
function alertText(html: string): string {
  const inner = html.match(/<p[^>]*role="alert"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '';
  return inner
    .replace(/<(\w+)[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/\1>/g, '')
    .replace(/<[^>]+>/g, '');
}

describe('ErrorNotice', () => {
  it.each(variants)('%s: 文だけなら、番号と再試行は出ない', (variant) => {
    const html = render({ variant, message: '見つかりませんでした。' });

    expect(html).toContain('見つかりませんでした。');
    expect(html).not.toContain('お問い合わせ番号');
    expect(html).not.toContain('再試行');
  });

  it.each(variants.flatMap((v) => ['abc-123', 'ZX9'].map((r) => [v, r] as const)))(
    '%s: 番号 %s を渡すと「お問い合わせ番号: …」が出る',
    (variant, reference) => {
      const html = render({ variant, reference });

      expect(html).toContain(`お問い合わせ番号: <code class="font-mono">${reference}</code>`);
      expect(html).not.toContain('再試行');
    },
  );

  // ADR-015 の5節: Next.js の digest は「お問い合わせ番号」ではなく「エラーID」として出す
  it.each(['エラーID', '追跡ID'])(
    'referenceLabel %s を渡すと、番号の呼び名が替わる',
    (referenceLabel) => {
      const html = render({ variant: 'page', reference: 'abc-123', referenceLabel });

      expect(html).toContain(`${referenceLabel}: <code class="font-mono">abc-123</code>`);
      expect(html).not.toContain('お問い合わせ番号');
    },
  );

  it.each(variants)('%s: 再試行の処理があるときだけ、「再試行」のボタンが出る', (variant) => {
    const html = render({ variant, onRetry: () => {} });

    expect(html).toMatch(/<button[^>]*type="button"[^>]*>再試行<\/button>/);
    expect(html).not.toContain('お問い合わせ番号');
  });

  it('再試行を押すと、渡した処理が呼ばれる', () => {
    const onRetry = vi.fn();
    render({ variant: 'section', onRetry });

    expect(onRetry).not.toHaveBeenCalled();
    pressed.props?.onClick?.({} as never);

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  // 読み上げで割り込むのは文だけ。長い番号やボタンまで読み上げさせない
  it.each(variants)('%s: role="alert" は文だけに付き、番号とボタンを含まない', (variant) => {
    const html = render({
      variant,
      message: '失敗しました。',
      reference: 'abc-123',
      onRetry: () => {},
    });

    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(alertText(html)).toBe('失敗しました。');
  });

  it.each(variants)('%s: 文は読み上げから隠れていない', (variant) => {
    expect(alertText(render({ variant, message: '失敗しました。' }))).toContain('失敗しました。');
  });

  it.each(variants)('%s: 「再試行」は、文の id を aria-describedby で指す', (variant) => {
    const html = render({ variant, onRetry: () => {} });

    const id = html.match(/<p id="([^"]+)"[^>]*role="alert"/)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`aria-describedby="${id}"`);
  });

  // 画面へ組み込むときの余白や最大幅を、外から渡せる
  it.each(variants)('%s: className は外枠に付く', (variant) => {
    const html = render({ variant, className: 'max-w-sm' });

    expect(html).toMatch(/^<div class="[^"]*\bmax-w-sm\b/);
  });

  // 既定の余白（action・section は p-3）は、渡したクラスで置き換わり、元のクラスは残らない
  it.each(['action', 'section'] as const)(
    '%s: className の p-6 は、既定の p-3 を置き換える',
    (variant) => {
      const root = render({ variant, className: 'p-6' })
        .match(/^<div class="([^"]*)"/)?.[1]
        .split(' ');

      expect(root).toContain('p-6');
      expect(root).not.toContain('p-3');
    },
  );

  it.each(variants)('%s: 「再試行」は外枠の直下にあり、包む要素が無い', (variant) => {
    const html = render({ variant, onRetry: () => {} });

    expect(html).toMatch(/<\/p><button /);
  });
});
