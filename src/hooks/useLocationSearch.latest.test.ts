import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocationSearcher, isSearchEmpty, type SearchResult } from './useLocationSearch';

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

const place = (name: string): SearchResult => ({
  place_id: name,
  name,
  formatted_address: name,
  latitude: 0,
  longitude: 0,
});

/** useState の代わり。view は、query を打ってあるときに画面に出るもの */
function createSearcher() {
  const state = {
    results: [] as SearchResult[],
    isLoading: false,
    error: null as string | null,
    answeredQuery: null as string | null,
  };
  const searcher = createLocationSearcher({
    setResults: (v) => {
      state.results = v;
    },
    setIsLoading: (v) => {
      state.isLoading = v;
    },
    setError: (v) => {
      state.error = v;
    },
    setAnsweredQuery: (v) => {
      state.answeredQuery = v;
    },
  });
  const view = (query: string) => ({
    names: state.results.map((r) => r.name),
    isLoading: state.isLoading,
    error: state.error,
    isEmpty: isSearchEmpty(query, state.answeredQuery, state.results),
  });
  return { view, ...searcher };
}

const ok = (...names: string[]) => Response.json({ data: names.map(place) });
const failed = () => new Response('{}', { status: 500 });

/** 解決を外から決められる fetch。呼ばれた順に resolve 関数を積む */
function deferredFetch() {
  const pending: Array<(res: Response) => void> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve))),
  );
  return pending;
}

const nothing = { names: [], isLoading: false, error: null, isEmpty: false };

afterEach(() => {
  vi.unstubAllGlobals();
});

// 期待値の出どころ: オーナーの依頼（場所の検索は、最後に頼んだ検索の答えだけを表示する）
describe('場所の検索は、最後に頼んだものだけを反映する', () => {
  it.each([
    ['結果', () => ok('東京')],
    ['0件', () => ok()],
    ['エラー', failed],
  ])('遅れて届いた前の答え（%s）は使わない', async (_label, late) => {
    const { view, search } = createSearcher();
    const pending = deferredFetch();

    const first = search('東京');
    const second = search('横浜');
    pending[1](ok('横浜'));
    await second;
    pending[0](late());
    await first;

    expect(view('横浜')).toEqual({ ...nothing, names: ['横浜'] });
  });

  it.each([
    ['結果', () => ok('東京')],
    ['エラー', failed],
  ])(
    '前の検索が先に終わっても（%s）、最後の検索が終わるまで検索中のまま',
    async (_label, early) => {
      const { view, search } = createSearcher();
      const pending = deferredFetch();

      const first = search('東京');
      const second = search('横浜');
      pending[0](early());
      await first;
      expect(view('横浜')).toEqual({ ...nothing, isLoading: true });

      pending[1](ok('横浜'));
      await second;
      expect(view('横浜')).toEqual({ ...nothing, names: ['横浜'] });
    },
  );

  it('次の検索を始めても、前の結果は答えが届くまで残す', async () => {
    const { view, search } = createSearcher();
    const pending = deferredFetch();

    const first = search('東京');
    pending[0](ok('東京'));
    await first;
    const second = search('横浜');
    expect(view('横浜')).toEqual({ ...nothing, names: ['東京'], isLoading: true });

    pending[1](failed());
    await second;
    expect(view('横浜')).toEqual({ ...nothing, error: '検索に失敗しました' });
  });

  it('次の検索を始めたら、前のエラーを消す', async () => {
    const { view, search } = createSearcher();
    const pending = deferredFetch();

    const first = search('東京');
    pending[0](failed());
    await first;
    search('横浜');

    expect(view('横浜')).toEqual({ ...nothing, isLoading: true });
  });
});

describe('1文字以下にしたあとは、前の答えを出さない', () => {
  it.each([
    ['結果', () => ok('東京')],
    ['エラー', failed],
  ])('空の検索に切り替わったら、出ていた%sを消す', async (_label, answer) => {
    const { view, search } = createSearcher();
    const pending = deferredFetch();

    const first = search('東京');
    pending[0](answer());
    await first;
    await search('東');

    expect(view('東')).toEqual(nothing);
  });

  // 待ち時間が切れるのと同時に文字を消すと、消したあとに検索が始まる
  it('消した直後に始まった検索でも、検索中の印を出さない', () => {
    const { view, onType, search } = createSearcher();
    deferredFetch();

    onType('');
    search('東京');

    expect(view('')).toEqual(nothing);
  });

  it('1文字以下のあいだに届いた答えは、空の検索に切り替わったあとは戻しても出さない', async () => {
    const { view, onType, search } = createSearcher();
    const pending = deferredFetch();

    onType('東京');
    const first = search('東京');
    onType('東');
    pending[0](ok('東京'));
    await first;
    await search('東');
    onType('東京');

    expect(view('東京')).toEqual(nothing);
  });

  it.each([
    ['結果', () => ok('東京')],
    ['エラー', failed],
  ])('空の検索に切り替わったあとに届いた答え（%s）', async (_label, late) => {
    const { view, onType, search } = createSearcher();
    const pending = deferredFetch();

    onType('東京');
    const first = search('東京');
    onType('東');
    await search('東');
    expect(view('東')).toEqual(nothing);
    pending[0](late());
    await first;

    expect(view('東')).toEqual(nothing);
    // 2文字以上に戻しても、捨てた答えは出てこない
    onType('東北');
    expect(view('東北')).toEqual(nothing);
  });

  it.each([
    ['結果', () => ok('東京')],
    ['エラー', failed],
  ])('空の検索に切り替わる前（打ってから約0.3秒）に届いた答え（%s）', async (_label, late) => {
    const { view, onType, search } = createSearcher();
    const pending = deferredFetch();

    onType('東京');
    const first = search('東京');
    onType('');
    expect(view('')).toEqual(nothing);
    pending[0](late());
    await first;

    expect(view('')).toEqual(nothing);
  });

  // 待ち時間のうちに同じ言葉へ戻すと、検索は呼び直されない。答えを捨てると、何も出ないままになる
  it('約0.3秒のうちに同じ言葉へ戻したら、届いていた答えを出す', async () => {
    const { view, onType, search } = createSearcher();
    const pending = deferredFetch();

    onType('東京');
    const first = search('東京');
    onType('東');
    pending[0](ok('東京'));
    await first;
    onType('東京');

    expect(view('東京')).toEqual({ ...nothing, names: ['東京'] });
  });

  it('答えが届く前に同じ言葉へ戻したら、検索中の印も戻す', async () => {
    const { view, onType, search } = createSearcher();
    const pending = deferredFetch();

    onType('東京');
    const first = search('東京');
    onType('東');
    onType('東京');
    expect(view('東京')).toEqual({ ...nothing, isLoading: true });

    pending[0](ok('東京'));
    await first;
    expect(view('東京')).toEqual({ ...nothing, names: ['東京'] });
  });
});

describe('「見つかりませんでした」を出すのは、打ってある言葉の答えが0件だったときだけ', () => {
  it('検索しているあいだは出さず、0件の答えが届いたら出す', async () => {
    const { view, search } = createSearcher();
    const pending = deferredFetch();

    expect(view('東京').isEmpty).toBe(false);
    const first = search('東京');
    expect(view('東京').isEmpty).toBe(false);
    pending[0](ok());
    await first;
    expect(view('東京').isEmpty).toBe(true);

    // 打ち直した直後（検索を始める前）と、次の検索のあいだ
    expect(view('横浜').isEmpty).toBe(false);
    const second = search('横浜');
    expect(view('横浜').isEmpty).toBe(false);
    pending[1](failed());
    await second;
    expect(view('横浜')).toEqual({ ...nothing, error: '検索に失敗しました' });
  });

  it('0件だった言葉をもう一度検索しているあいだも出さない', async () => {
    const { view, search } = createSearcher();
    const pending = deferredFetch();

    const first = search('東京');
    pending[0](ok());
    await first;
    const second = search('横浜');
    pending[1](failed());
    await second;
    search('東京');

    expect(view('東京')).toEqual({ ...nothing, isLoading: true });
  });

  it('結果があるときは出さない', () => {
    expect(isSearchEmpty('東京', '東京', [place('東京')])).toBe(false);
  });

  // 画面は打ったままの文字を送るので、空白だけの違いでも、別の検索として答えを待つ
  it.each(['東京 ', ' 東京'])(
    '前後の空白が違う「%s」は、その答えが届くまで出さない',
    async (query) => {
      const { view, search } = createSearcher();
      const pending = deferredFetch();

      const first = search('東京');
      pending[0](ok());
      await first;
      expect(view(query).isEmpty).toBe(false);

      const second = search(query);
      pending[1](ok());
      await second;
      expect(view(query).isEmpty).toBe(true);
    },
  );
});
