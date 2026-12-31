import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ErrorNotice } from '@/components/molecules/ErrorNotice';
import type { useLocationSearch } from '@/hooks/useLocationSearch';
import { FreeSearchTab } from './FreeSearchTab';

// node 環境で effect が動かず、検索を実際に始められないので、フックの戻り値で失敗の状態を作る。
// 検索から表示までの通しは e2e/location.spec.ts（E2E-LOC-03・05）で確かめる
type Search = ReturnType<typeof useLocationSearch>;
const stub = vi.hoisted(() => ({
  search: null as unknown,
  notice: null as null | ComponentProps<typeof ErrorNotice>,
}));
vi.mock('@/hooks/useLocationSearch', () => ({ useLocationSearch: () => stub.search }));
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

function render(error: Search['error'], retry: Search['retry'] = async () => {}) {
  stub.search = { results: [], isLoading: false, isEmpty: false, error, retry } satisfies Search;
  return renderToStaticMarkup(<FreeSearchTab />);
}

beforeEach(() => {
  stub.notice = null;
});

// 期待値の出どころ: issue #583 の 39-1〜39-3
describe('FreeSearchTab の失敗の表示 (#583)', () => {
  it('失敗していなければ、何も出さない', () => {
    expect(render(null)).not.toContain('role="alert"');
  });

  it.each(['trace-1', 'trace-2'])('お問い合わせ番号 %s があれば、文と一緒に出す', (reference) => {
    const html = render({
      message: 'サーバーで問題が発生しました。',
      canRetry: false,
      reference,
      errors: [],
    });

    expect(html).toContain('サーバーで問題が発生しました。');
    expect(html).toContain('お問い合わせ番号');
    expect(html).toContain(reference);
    expect(html).not.toContain('再試行');
  });

  it('再試行できる失敗では「再試行」を出し、押すと検索し直す。番号が無ければ出さない', () => {
    const retry = vi.fn(async () => {});
    const html = render({ message: '通信できませんでした。', canRetry: true, errors: [] }, retry);

    expect(html).toContain('再試行');
    expect(html).not.toContain('お問い合わせ番号');
    stub.notice?.onRetry?.();
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
