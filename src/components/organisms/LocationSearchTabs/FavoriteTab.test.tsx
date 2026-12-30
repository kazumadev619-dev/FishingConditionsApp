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
      hasLoaded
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
      hasLoaded: false,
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

// 期待値の出どころ: ADR-015 の1節（1つの操作の失敗は、押したボタンの近く）、#583 の 39-3
describe('削除の失敗の表示 (#583)', () => {
  const favorites = ['A', 'B'].map((locationId) => ({
    id: `fav-${locationId}`,
    locationId,
    name: `場所${locationId}`,
    latitude: 0,
    longitude: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  }));

  it('失敗した行の下に、文と番号と「再試行」を出し、押すとその行を削除し直す', () => {
    const onRemove = vi.fn(async () => {});
    const html = render({
      favorites,
      removeFailures: {
        A: {
          message: '一時的に利用できません。',
          canRetry: true,
          reference: 'trace-1',
          errors: [],
        },
      },
      onRemove,
    });

    const at = ['場所A', '一時的に利用できません。', 'trace-1', '再試行', '場所B'].map((text) =>
      html.indexOf(text),
    );
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    stub.notice?.onRetry?.();
    expect(onRemove).toHaveBeenCalledWith(favorites[0]);
  });

  it('再試行できない失敗では「再試行」を出さない', () => {
    const html = render({
      favorites,
      removeFailures: { B: { message: 'ログインが必要です。', canRetry: false, errors: [] } },
    });

    expect(html).toContain('ログインが必要です。');
    expect(html).not.toContain('再試行');
  });
});

// 期待値の出どころ: docs/reference/api-error-handling.md の「画面の文の選び方」（追加の答えを待つ行は、押せず、消せない）
it.each([
  [true, 2],
  [undefined, 0],
] as const)(
  '追加の答えを待つ行（isPending: %s）で、押せないボタンは %i つ (#583)',
  (isPending, count) => {
    const html = render({
      favorites: [
        {
          id: 'temp-1',
          locationId: 'temp-1',
          name: '場所A',
          latitude: 0,
          longitude: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          isPending,
        },
      ],
    });

    expect(html).toContain('場所A');
    expect(html.match(/<button[^>]* disabled=""/g) ?? []).toHaveLength(count);
  },
);

// 期待値の出どころ: docs/reference/api-error-handling.md の「画面の文の選び方」（前の一覧を残し、文を一覧の上に出す）
describe('取り直しの失敗の表示 (#583)', () => {
  const error = { message: '一時的に利用できません。', canRetry: true, errors: [] };
  const favorites = [
    {
      id: 'fav-A',
      locationId: 'A',
      name: '場所A',
      latitude: 0,
      longitude: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];

  it.each([
    ['一覧', favorites, '場所A'],
    ['「お気に入りはまだありません」', [], 'お気に入りはまだありません'],
  ])('一度読めたあとは、文と「再試行」を、%sの上に出す', (_label, rows, text) => {
    const html = render({ favorites: rows, error });

    const at = [error.message, '再試行', text].map((t) => html.indexOf(t));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('一度も読めていなければ、追加した場所があっても、文だけを出す', () => {
    const html = render({ favorites, error, hasLoaded: false });

    expect(html).toContain(error.message);
    expect(html).not.toContain('場所A');
  });
});
