import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ErrorNotice } from '@/components/molecules/ErrorNotice';
import { FavoriteTab } from './FavoriteTab';

// 読み込みから表示までの通しは e2e/favorites.spec.ts（E2E-FAV-03）で確かめる
type Props = ComponentProps<typeof FavoriteTab>;
const stub = vi.hoisted(() => ({ notice: null as null | ComponentProps<typeof ErrorNotice> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
// 押す操作を確かめるため、受け取った props を控える（描画は本物のまま）
vi.mock('@/components/molecules/ErrorNotice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/molecules/ErrorNotice')>();
  return {
    ErrorNotice: (props: ComponentProps<typeof actual.ErrorNotice>) => {
      stub.notice = props;
      return actual.ErrorNotice(props);
    },
  };
});

const render = (props: Partial<Props>) =>
  renderToStaticMarkup(
    <FavoriteTab
      favorites={[]}
      isLoading={false}
      error={null}
      onRemove={async () => {}}
      onRefresh={() => {}}
      {...props}
    />,
  );

beforeEach(() => {
  stub.notice = null;
});

// 期待値の出どころ: issue #583 の 39-1〜39-3
describe('FavoriteTab の失敗の表示 (#583)', () => {
  it('失敗していなければ、失敗の表示を出さない', () => {
    const html = render({});

    expect(html).not.toContain('role="alert"');
    expect(html).toContain('お気に入りはまだありません');
  });

  it.each(['trace-1', 'trace-2'])('お問い合わせ番号 %s があれば、文と一緒に出す', (reference) => {
    const html = render({
      error: { message: 'サーバーで問題が発生しました。', canRetry: false, reference, errors: [] },
    });

    expect(html).toContain('サーバーで問題が発生しました。');
    expect(html).toContain('お問い合わせ番号');
    expect(html).toContain(reference);
    expect(html).not.toContain('再試行');
    expect(html).not.toContain('お気に入りはまだありません');
  });

  it('再試行できる失敗では「再試行」を出し、押すと読み込み直す。番号が無ければ出さない', () => {
    const onRefresh = vi.fn();
    const html = render({
      error: { message: '通信できませんでした。', canRetry: true, errors: [] },
      onRefresh,
    });

    expect(html).toContain('通信できませんでした。');
    expect(html).toContain('再試行');
    expect(html).not.toContain('お問い合わせ番号');
    stub.notice?.onRetry?.();
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
