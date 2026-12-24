import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// client.ts は読み込み時に API キーを読む
vi.hoisted(() => vi.stubEnv('OPENWEATHERMAP_API_KEY', 'test-key'));
const store = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  counters: new Map<string, { count: number; ttlSeconds: number }>(),
  down: false,
}));
vi.mock('./cache/client', () => ({
  cache: {
    get: async (key: string) =>
      store.values.has(key) ? { hit: true, value: store.values.get(key) } : { hit: false },
    set: async (key: string, value: unknown) => {
      store.values.set(key, JSON.parse(JSON.stringify(value)));
      return true;
    },
    increment: async (key: string, ttlSeconds: number) => {
      if (store.down) return null;
      const counter = store.counters.get(key) ?? { count: 0, ttlSeconds };
      counter.count++;
      store.counters.set(key, counter);
      return counter.count;
    },
  },
}));
vi.mock('@/auth', () => ({ auth: vi.fn() }));
vi.mock('./logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { getCurrentWeather, getForecast } from './openWeatherService';

// 仕様: docs/reference/api-integration.md「天気の呼び出し回数の上限」。
// 実際の HTTP の呼び出しを、/weather と /forecast を合わせて、アプリ全体で毎分 20 回まで。
// 回数そのものが仕様なので、fetch の回数を検証する（testing-policy 5節の「回数の例外」）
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
const respond = (url: string) =>
  Response.json(url.includes('/forecast') ? { list: [] } : rawWeather);
const fetchMock = vi.fn(async (url: string) => respond(url));

/** 別々の地点の天気を n 回取る（キャッシュに当たらない） */
async function useWeather(n: number) {
  for (let i = 0; i < n; i++) await getCurrentWeather(30 + i, 139);
}

beforeEach(() => {
  store.values.clear();
  store.counters.clear();
  store.down = false;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url) => respond(url));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('天気の呼び出し回数の上限', () => {
  it('/weather と /forecast を合わせて 20 回まで呼び、21 回目は呼ばずに RATE_LIMITED を投げる', async () => {
    await useWeather(10);
    for (let i = 0; i < 10; i++) await getForecast(30 + i, 139);
    expect(fetchMock).toHaveBeenCalledTimes(20);

    await expect(getForecast(50, 139)).rejects.toMatchObject(LIMITED);
    await expect(getCurrentWeather(50, 139)).rejects.toMatchObject(LIMITED);

    expect(fetchMock).toHaveBeenCalledTimes(20);
  });

  it('自動リトライも 1 回ずつ数え、途中で上限に届いたらそれ以上は呼ばない', async () => {
    vi.useFakeTimers();
    await useWeather(18);
    fetchMock.mockImplementation(async () => new Response('down', { status: 503 }));

    const failed = expect(getCurrentWeather(50, 139)).rejects.toMatchObject(LIMITED);
    await vi.runAllTimersAsync();
    await failed;

    // 18 回 + 最初の呼び出し + リトライ 1 回
    expect(fetchMock).toHaveBeenCalledTimes(20);
  });

  it('キャッシュから返すときは数えず、上限に届いたあとも返す', async () => {
    await getCurrentWeather(30, 139);
    for (let i = 0; i < 30; i++) await getCurrentWeather(30, 139);
    await useWeather(20);
    expect(fetchMock).toHaveBeenCalledTimes(20);

    await expect(getCurrentWeather(50, 139)).rejects.toMatchObject(LIMITED);
    await expect(getCurrentWeather(30, 139)).resolves.toMatchObject({ fromCache: true });
  });

  it('同じ地点への同時の要求は、まとめて 1 回と数える', async () => {
    await Promise.all(Array.from({ length: 30 }, () => getCurrentWeather(60, 139)));

    await useWeather(19);

    expect(fetchMock).toHaveBeenCalledTimes(20);
  });

  it('上限で得られなかった結果はキャッシュに入れず、次の 1 分には取得できる', async () => {
    await useWeather(20);
    const cachedKeys = [...store.values.keys()];

    await expect(getCurrentWeather(50, 139)).rejects.toMatchObject(LIMITED);
    await expect(getForecast(50, 139)).rejects.toMatchObject(LIMITED);
    expect([...store.values.keys()]).toEqual(cachedKeys);

    expect([...store.counters.values()].map((counter) => counter.ttlSeconds)).toEqual([60]);
    store.counters.clear(); // 60 秒の期限が切れた状態
    await expect(getCurrentWeather(50, 139)).resolves.toMatchObject({ fromCache: false });
  });

  it('片方が取れたあとに上限へ届いても、取れたほうは返し続ける', async () => {
    await useWeather(19);
    await getCurrentWeather(50, 139);

    await expect(getForecast(50, 139)).rejects.toMatchObject(LIMITED);
    await expect(getCurrentWeather(50, 139)).resolves.toMatchObject({ fromCache: true });
  });

  it('Redis が使えないときは制限しない（isRateLimited の決まり）', async () => {
    store.down = true;

    await useWeather(25);

    expect(fetchMock).toHaveBeenCalledTimes(25);
  });
});
