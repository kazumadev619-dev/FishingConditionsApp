// 反証テスト（実装者とは別のモデルのエージェント Antigravity が提案。
// 仕様: docs/reference/api-integration.md「天気の呼び出し回数の上限」、docs/reference/api-error-handling.md「上流の応答が不正なとき」）
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// サービス・ApiClient・rateLimit は実物を使い、天気の計数だけを「上限を超えた」状態にする
vi.hoisted(() => vi.stubEnv('OPENWEATHERMAP_API_KEY', 'dummy'));
const cacheMock = vi.hoisted(() => ({
  get: vi.fn(async () => ({ hit: false })),
  set: vi.fn<(key: string) => Promise<boolean>>(async () => true),
  increment: vi.fn(async (key: string) => (key === 'ratelimit:openweather' ? 21 : 1)),
}));
const loggerMock = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'user-1' } }) }));
vi.mock('@/lib/cache/client', () => ({ cache: cacheMock }));
vi.mock('@/lib/logger', () => ({ logger: loggerMock }));
vi.mock('./resolveLocation', () => ({
  resolveLocation: async () => ({
    name: '東京湾（芝浦）',
    latitude: 35.6419,
    longitude: 139.7483,
    prefectureCode: '13',
    portCode: '2',
  }),
}));
vi.mock('@/components/organisms/DashboardGrid', () => ({
  DashboardGrid: () => 'SCORE_RENDERED',
}));

import DashboardPage from './page';

// tide736 の応答の最小の形
const tide = { status: 1, tide: { port: { prefecture_code: 13, harbor_code: 2 }, chart: {} } };
const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => Response.json(tide));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('反証: /dashboard が実物のサービスを通して天気の上限に届いたとき', () => {
  it('天気を呼ばず、点数を出さず、天気をキャッシュに入れず、上限の画面とログを出す', async () => {
    const html = renderToStaticMarkup(await DashboardPage({ searchParams: Promise.resolve({}) }));

    // 外部サービスの回数の上限は 503（ADR-014 の4節）。文は ADR-015 の2節
    expect(html).toContain('一時的に利用できません。時間をおいて、もう一度お試しください。');
    expect(html).not.toContain('SCORE_RENDERED');
    // 回数の例外（testing-policy 5節）: 上限に届いたら送らず、キャッシュに入れず、error ログを 1 行残す仕様
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('openweathermap'))).toEqual([]);
    expect(cacheMock.set.mock.calls.filter(([key]) => !key.startsWith('tide:'))).toEqual([]);
    expect(loggerMock.error).toHaveBeenCalledTimes(1);
    expect(loggerMock.error.mock.calls[0]?.[0]).toMatchObject({
      type: 'API_ERROR',
      errorType: 'RATE_LIMITED',
      endpoint: '/dashboard',
      // 上流の 429 と見分けるための文
      message: 'OpenWeatherMap call limit reached in this app',
    });
  });
});
