import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/lib/logger';
import { GET as tide } from './conditions/tide/route';
import { GET as scores } from './scores/route';

// 潮汐のサービスとキャッシュのキー作りは実物を使い、Redis・天気・fetch だけを差し替える
const cacheMock = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('@/lib/cache/client', () => ({ cache: cacheMock }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/rateLimit', () => ({
  withUserRateLimit: (_name: string, handler: (userId: string) => unknown) => handler('user-1'),
}));
vi.mock('@/lib/openWeatherService', () => ({
  isWeatherApiConfigured: () => true,
  getCurrentWeather: vi.fn(async () => ({
    data: { windSpeed: 2, pressure: 1013, weather: { main: 'Clear', description: '' } },
    fromCache: false,
  })),
}));

const upstream = vi.fn();

beforeEach(() => {
  // import のときに出る警告も消すため、テストの前に消す
  vi.clearAllMocks();
  vi.useFakeTimers({ now: new Date('2026-10-12T12:00:00+09:00'), toFake: ['Date'] });
  cacheMock.get.mockResolvedValue({ hit: false });
  cacheMock.set.mockResolvedValue(true);
  upstream.mockImplementation(async () =>
    Response.json({
      status: 1,
      message: 'success',
      tide: { port: { prefecture_code: 13, harbor_code: 2, harbor_namej: '芝浦' }, chart: {} },
    }),
  );
  vi.stubGlobal('fetch', upstream);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Route = readonly [
  name: string,
  GET: (request: NextRequest) => Promise<Response>,
  base: string,
];
const routes: Route[] = [
  ['/api/conditions/tide', tide, '/api/conditions/tide?'],
  ['/api/scores', scores, '/api/scores?lat=35.6&lon=139.7&'],
];

const call = ([, GET, base]: Route, params: Record<string, string>) =>
  GET(new NextRequest(`https://app.test${base}${new URLSearchParams(params)}`));

// 根拠: docs/reference/api-error-handling.md「潮汐とスコアの入力の形」（上流は呼ばず、ログも出さない）
async function expectRejected(response: Response, error: string) {
  expect(response.status).toBe(400);
  expect((await response.json()).error).toBe(error);
  expect(upstream).not.toHaveBeenCalled();
  expect(cacheMock.get).not.toHaveBeenCalled();
  expect(cacheMock.set).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
  expect(logger.warn).not.toHaveBeenCalled();
  expect(logger.error).not.toHaveBeenCalled();
}

// 根拠: docs/reference/api-error-handling.md「潮汐とスコアの入力の形」
describe.each(routes)('%s の都道府県コードと港コードの形', (...route) => {
  it.each(['02', '00', '013', '100', '1a', '-1', '１３', '13\n'])(
    '都道府県コード %j は 400 を返し、上流もキャッシュもログも使わない',
    async (prefectureCode) => {
      const response = await call(route, { prefectureCode, portCode: '2' });

      await expectRejected(response, 'Invalid prefectureCode format');
    },
  );

  it.each(['02', '00', '0002', '10000', '1'.repeat(20), '2a', 'abc', '-1', '２', '2\n'])(
    '港コード %j は 400 を返し、上流もキャッシュもログも使わない',
    async (portCode) => {
      const response = await call(route, { prefectureCode: '13', portCode });

      await expectRejected(response, 'Invalid portCode format');
    },
  );

  it.each(['0', '99'])('都道府県コード %j は通る', async (prefectureCode) => {
    const response = await call(route, { prefectureCode, portCode: '2' });

    expect(response.status).toBe(200);
  });

  it.each(['0', '9999'])('港コード %j は通る', async (portCode) => {
    const response = await call(route, { prefectureCode: '13', portCode });

    expect(response.status).toBe(200);
  });

  it('code.csv のすべての港が通る', async () => {
    const ports = readFileSync(path.join(process.cwd(), 'code.csv'), 'utf-8')
      .trim()
      .split('\n')
      .slice(1)
      .map((line) => line.split(','));
    expect(ports).toHaveLength(736);

    const rejected: string[] = [];
    for (const [prefectureCode, portCode] of ports) {
      const response = await call(route, { prefectureCode, portCode });
      if (response.status !== 200) rejected.push(`${prefectureCode}-${portCode}`);
    }

    expect(rejected).toEqual([]);
  });
});

// 根拠: docs/reference/api-error-handling.md「潮汐とスコアの入力の形」（日本時間の今日の前後 7 日）
describe.each(routes)('%s の日付の範囲', (...route) => {
  // どちらも日本時間では 10/12。UTC では、0:00 はまだ 10/11
  describe.each(['2026-10-12T00:00:00+09:00', '2026-10-12T23:59:59+09:00'])('%s', (now) => {
    beforeEach(() => vi.setSystemTime(new Date(now)));

    it.each(['2026-10-05', '2026-10-12', '2026-10-19'])('%s は通る', async (date) => {
      const response = await call(route, { prefectureCode: '13', portCode: '2', date });

      expect(response.status).toBe(200);
    });

    it.each(['2026-10-04', '2026-10-20', '2016-10-12', '2036-10-12'])(
      '%s は 400 を返し、上流もキャッシュもログも使わない',
      async (date) => {
        const response = await call(route, { prefectureCode: '13', portCode: '2', date });

        await expectRejected(response, 'Invalid date. Must be within 7 days of today (JST)');
      },
    );
  });

  it('月と年をまたいでも、前後 7 日で数える', async () => {
    vi.setSystemTime(new Date('2026-12-28T09:00:00+09:00'));
    const status = async (date: string) =>
      (await call(route, { prefectureCode: '13', portCode: '2', date })).status;

    expect(await status('2027-01-04')).toBe(200);
    expect(await status('2027-01-05')).toBe(400);
  });

  it('date を省略すると、日本時間の今日として通る', async () => {
    vi.setSystemTime(new Date('2026-10-12T00:00:00+09:00'));

    const response = await call(route, { prefectureCode: '13', portCode: '2' });

    expect(response.status).toBe(200);
    const url = new URL(String(upstream.mock.calls[0][0]));
    expect(['yr', 'mn', 'dy'].map((k) => url.searchParams.get(k))).toEqual(['2026', '10', '12']);
  });

  it('存在しない日付は、範囲ではなく形の誤りとして 400 を返す', async () => {
    const response = await call(route, {
      prefectureCode: '13',
      portCode: '2',
      date: '2026-10-32',
    });

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(
      'Invalid date. Use an existing date in YYYY-MM-DD format',
    );
  });
});
