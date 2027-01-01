import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportClientError } from '@/lib/clientErrors';
import DashboardError from './dashboard/error';
import AppError from './error';
import GlobalError from './global-error';

// node 環境には DOM が無く、renderToStaticMarkup は effect を実行しない。
// effect の中身（例外の記録）を確かめるため、描画中に即実行させる
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (effect: () => void) => effect(),
}));
// 地点を切り替えたときに画面が外れることは、E2E-ERR-02 で確かめる
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/clientErrors', () => ({ reportClientError: vi.fn() }));

const reportError = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('reportError', reportError);
});
afterEach(() => vi.unstubAllGlobals());

const screens = [
  ['error.tsx', AppError],
  ['global-error.tsx', GlobalError],
  ['dashboard/error.tsx', DashboardError],
] as const;

// 期待値の出どころは ADR-015 の2節（500 の文）と5節
describe.each(screens)('%s（ADR-015 の5節）', (_name, Screen) => {
  const render = (error: unknown) =>
    renderToStaticMarkup(<Screen error={error} reset={() => {}} />);

  it('500 と同じ文を出し、再試行は出さない', () => {
    const html = render(new Error('boom'));

    expect(html).toContain('サーバーで問題が発生しました。');
    expect(html).not.toContain('再試行');
    expect(html).not.toContain('<button');
  });

  it.each(['1234567890', '587521243'])('digest %s を「エラーID」として出す', (digest) => {
    const html = render(Object.assign(new Error('boom'), { digest }));

    expect(html).toContain(`エラーID: <code class="font-mono">${digest}</code>`);
    expect(html).not.toContain('お問い合わせ番号');
  });

  // digest が無いのはブラウザで投げられた例外。本番でも message は伏せられずに届く
  it('digest が無ければ、エラーIDの行を出さない', () => {
    expect(render(new Error('boom'))).not.toContain('エラーID');
  });

  it('digest が空文字なら、無いものとして、エラーIDの行を出さない', () => {
    const html = render(Object.assign(new Error('boom'), { digest: '' }));

    expect(html).toContain('サーバーで問題が発生しました。');
    expect(html).not.toContain('エラーID');
  });

  it.each([undefined, 'd1'])('例外の文を出さない（digest: %s）', (digest) => {
    const html = render(Object.assign(new Error('Raw query failed. Code: 53000'), { digest }));

    expect(html).not.toContain('Raw query failed');
  });

  // Next.js の error.js の文書: ブラウザで投げられた値はそのまま渡り、Error とは限らない
  it.each([null, undefined, 'THROWN-STRING', { digest: { secret: 'THROWN-OBJECT' } }])(
    'Error でない値（%j）でも、文だけを出す',
    (thrown) => {
      const html = render(thrown);

      expect(html).toContain('サーバーで問題が発生しました。');
      expect(html).not.toContain('エラーID');
      expect(html).not.toContain('THROWN-');
    },
  );
});

describe('例外の記録（#247。画面を足しても、記録の動きは変えない）', () => {
  const error = new Error('boom');

  // window の error に流れると、instrumentation-client.ts が window-error として送る
  it.each([
    ['error.tsx', AppError],
    ['global-error.tsx', GlobalError],
  ] as const)('%s は window の error に流し、自分では送らない', (_name, Screen) => {
    renderToStaticMarkup(<Screen error={error} />);

    expect(reportError).toHaveBeenCalledWith(error);
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it('dashboard/error.tsx は dashboard-error として送り、window の error には流さない', () => {
    renderToStaticMarkup(<DashboardError error={error} reset={() => {}} />);

    expect(reportClientError).toHaveBeenCalledWith(error, 'dashboard-error');
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe('global-error.tsx の外枠', () => {
  // root layout の代わりに出るので、自分で持つ（Next.js の error.js の文書の Global Error）
  it('html（日本語）と body と題名を持つ', () => {
    const html = renderToStaticMarkup(<GlobalError error={new Error('boom')} />);

    expect(html).toMatch(/^<html lang="ja">/);
    expect(html).toContain('<body');
    expect(html).toContain('<title>Fishing Conditions App</title>');
  });
});
