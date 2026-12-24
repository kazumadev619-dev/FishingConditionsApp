import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// rateLimit・サービス・ApiClient は実物を使い、天気の計数だけを「上限を超えた」状態にする
vi.hoisted(() => vi.stubEnv('OPENWEATHERMAP_API_KEY', 'dummy'));
const cacheMock = vi.hoisted(() => ({
  get: vi.fn(async () => ({ hit: false })),
  set: vi.fn<(key: string) => Promise<boolean>>(async () => true),
  increment: vi.fn(async (key: string) => (key === 'ratelimit:openweather' ? 21 : 1)),
}));
vi.mock('@/lib/cache/client', () => ({ cache: cacheMock }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'user-1' } }) }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET as scores } from './scores/route';
import { GET as weather } from './weather/route';

// tide736 の応答の最小の形
const tide = { status: 1, tide: { port: { prefecture_code: 13, harbor_code: 2 }, chart: {} } };
const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => Response.json(tide));

beforeEach(() => vi.stubGlobal('fetch', fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// 仕様: docs/reference/api-integration.md「天気の呼び出し回数の上限」
describe('天気の上限に届いたとき、天気を使うルートは同じエラーを返す', () => {
  it.each([
    ['/api/weather（現在）', weather, '/api/weather?lat=35.6&lon=139.7'],
    ['/api/weather（予報）', weather, '/api/weather?lat=35.6&lon=139.7&type=forecast'],
    [
      '/api/scores',
      scores,
      '/api/scores?lat=35.6&lon=139.7&prefectureCode=13&portCode=2&date=2026-11-01',
    ],
    [
      '/api/scores（skipCache）',
      scores,
      '/api/scores?lat=35.6&lon=139.7&prefectureCode=13&portCode=2&date=2026-11-01&skipCache=true',
    ],
  ] as const)('%s', async (_name, GET, url) => {
    const response = await GET(new NextRequest(`https://app.test${url}`));

    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).toMatchObject({
      error: 'API の使用制限に達しました。数分後にお試しください。',
      code: 'RATE_LIMITED',
      retryable: false,
    });
    expect(body).not.toHaveProperty('score');
    // 仕様: 天気は呼ばず、天気とスコアをキャッシュに入れない（潮汐は取れたら入れる）
    expect(fetchMock.mock.calls.filter(([to]) => to.includes('openweathermap'))).toEqual([]);
    expect(cacheMock.set.mock.calls.filter(([key]) => !key.startsWith('tide:'))).toEqual([]);
  });
});
