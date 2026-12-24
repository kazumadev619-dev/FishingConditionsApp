// 反証テスト（実装者とは別のモデルのエージェント Antigravity が提案。
// 仕様: docs/reference/api-integration.md「天気の呼び出し回数の上限」、docs/reference/observability.md「上流の所要時間」）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubEnv('OPENWEATHERMAP_API_KEY', 'test-key'));
const store = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  counters: new Map<string, number>(),
}));
vi.mock('./cache/client', () => ({
  cache: {
    get: async (key: string) =>
      store.values.has(key) ? { hit: true, value: store.values.get(key) } : { hit: false },
    set: async (key: string, value: unknown) => {
      store.values.set(key, JSON.parse(JSON.stringify(value)));
      return true;
    },
    increment: async (key: string) => {
      const count = (store.counters.get(key) ?? 0) + 1;
      store.counters.set(key, count);
      return count;
    },
  },
}));
vi.mock('@/auth', () => ({ auth: vi.fn() }));
vi.mock('./logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { getCurrentWeather, getForecast } from './openWeatherService';
import { setupTestMeter } from './telemetry/testMeter';

const readMetric = setupTestMeter();

const LIMITED = { type: 'RATE_LIMITED', statusCode: 429, retryable: false };

const rawWeather = {
  coord: { lat: 35, lon: 139 },
  name: 'Tokyo',
  sys: { country: 'JP', sunrise: 1760220000, sunset: 1760260000 },
  main: { temp: 20, feels_like: 19, humidity: 60, pressure: 1013 },
  wind: { speed: 3, deg: 90 },
  clouds: { all: 10 },
  visibility: 10000,
  weather: [{ id: 800, main: 'Clear', description: '晴天', icon: '01d' }],
  dt: 1760230000,
  timezone: 32400,
};
const respond = async (url: string) =>
  Response.json(url.includes('/forecast') ? { list: [] } : rawWeather);
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(respond);

beforeEach(() => {
  store.values.clear();
  store.counters.clear();
  fetchMock.mockReset();
  fetchMock.mockImplementation(respond);
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// 回数の例外（testing-policy 5節）: 実際に送る HTTP の回数の上限が仕様
describe('反証: 天気の呼び出し回数の上限', () => {
  it('skipCache はキャッシュ済みの地点でも 1 回ごとに数え、上限に届いたら送らない', async () => {
    await getCurrentWeather(35, 139);
    for (let i = 0; i < 19; i++) await getCurrentWeather(35, 139, { skipCache: true });
    expect(fetchMock).toHaveBeenCalledTimes(20);

    await expect(getCurrentWeather(35, 139, { skipCache: true })).rejects.toMatchObject(LIMITED);
    await expect(getForecast(35, 139, { skipCache: true })).rejects.toMatchObject(LIMITED);

    expect(fetchMock).toHaveBeenCalledTimes(20);
  });

  it('別々の地点への同時の要求 25 件は、20 件だけ送り、残りを RATE_LIMITED にする', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 25 }, (_, i) => getCurrentWeather(30 + i, 139)),
    );

    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(5);
    for (const { reason } of rejected) expect(reason).toMatchObject(LIMITED);
    expect(fetchMock).toHaveBeenCalledTimes(20);
  });

  it('タイムアウトのリトライも 1 回ずつ数え、上限で送らなかった分は上流の計測に記録しない', async () => {
    vi.useFakeTimers();
    for (let i = 0; i < 18; i++) await getCurrentWeather(30 + i, 139);
    await readMetric('fishing.upstream.request.duration');
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );

    const failed = expect(getCurrentWeather(80, 139)).rejects.toMatchObject(LIMITED);
    await vi.runAllTimersAsync();
    await failed;

    expect(fetchMock).toHaveBeenCalledTimes(20);
    expect(await readMetric('fishing.upstream.request.duration')).toEqual([
      {
        attributes: { 'server.address': 'api.openweathermap.org', 'error.type': 'TIMEOUT' },
        value: 2,
      },
    ]);
  });
});
