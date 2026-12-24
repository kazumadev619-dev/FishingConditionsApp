import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/lib/logger';
import { getCurrentWeather } from '@/lib/openWeatherService';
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
  // Date の差し替えを先に戻す（逆だと、偽の時計の Date が残る）
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.unstubAllEnvs();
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
  expect(getCurrentWeather).not.toHaveBeenCalled();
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

// 根拠: docs/reference/api-error-handling.md「潮汐とスコアの入力の形」（日本時間の今日から 7 日後まで）
describe.each(routes)('%s の日付の範囲', (...route) => {
  // どちらも日本時間では 10/12。UTC では、0:00 はまだ 10/11
  describe.each(['2026-10-12T00:00:00+09:00', '2026-10-12T23:59:59+09:00'])('%s', (now) => {
    beforeEach(() => vi.setSystemTime(new Date(now)));

    it.each(['2026-10-12', '2026-10-13', '2026-10-19'])('%s は通る', async (date) => {
      const response = await call(route, { prefectureCode: '13', portCode: '2', date });

      expect(response.status).toBe(200);
    });

    it.each(['2026-10-11', '2026-10-05', '2026-10-20', '2016-10-12', '2036-10-12'])(
      '%s は 400 を返し、上流もキャッシュもログも使わない',
      async (date) => {
        const response = await call(route, { prefectureCode: '13', portCode: '2', date });

        await expectRejected(response, 'Invalid date. Must be from today to 7 days ahead (JST)');
      },
    );
  });

  it('月と年をまたいでも、今日から 7 日後までを通す', async () => {
    vi.setSystemTime(new Date('2026-12-28T09:00:00+09:00'));
    const status = async (date: string) =>
      (await call(route, { prefectureCode: '13', portCode: '2', date })).status;

    expect(await status('2027-01-04')).toBe(200);
    expect(await status('2027-01-05')).toBe(400);

    vi.setSystemTime(new Date('2027-01-01T00:00:00+09:00'));
    expect(await status('2026-12-31')).toBe(400);
    expect(await status('2027-01-01')).toBe(200);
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

const VALID = { prefectureCode: '13', portCode: '2' };
const FORMAT_ERROR = 'Invalid date. Use an existing date in YYYY-MM-DD format';
const RANGE_ERROR = 'Invalid date. Must be from today to 7 days ahead (JST)';

/** その日付を送ったときの HTTP ステータス */
const statusOf = async (route: Route, date: string) =>
  (await call(route, { ...VALID, date })).status;

/** date を省略したときに上流へ渡る日付 */
async function defaultDate(route: Route) {
  upstream.mockClear();
  expect((await call(route, VALID)).status).toBe(200);
  const { searchParams } = new URL(String(upstream.mock.calls[0][0]));
  return ['yr', 'mn', 'dy'].map((key) => searchParams.get(key)).join('-');
}

// 根拠: docs/reference/api-error-handling.md「潮汐とスコアの入力の形」（日本時間の今日から 7 日後まで）
describe.each(routes)('%s の日付の境目', (...route) => {
  it.each([
    ['UTC', 0],
    ['America/Los_Angeles', 420],
    ['America/New_York', 240],
    ['Pacific/Kiritimati', -840],
  ])('TZ=%s でも、日本時間の 0 時の前後 1ms で範囲と今日が切り替わる', async (tz, offset) => {
    vi.stubEnv('TZ', tz);

    vi.setSystemTime(new Date('2026-10-12T00:00:00.000+09:00').getTime() - 1);
    // TZ の指定が効いていること
    expect(new Date().getTimezoneOffset()).toBe(offset);
    expect(await statusOf(route, '2026-10-10')).toBe(400);
    expect(await statusOf(route, '2026-10-11')).toBe(200);
    expect(await statusOf(route, '2026-10-18')).toBe(200);
    expect(await statusOf(route, '2026-10-19')).toBe(400);
    expect(await defaultDate(route)).toBe('2026-10-11');

    vi.setSystemTime(new Date('2026-10-12T00:00:00.000+09:00'));
    expect(await statusOf(route, '2026-10-11')).toBe(400);
    expect(await statusOf(route, '2026-10-12')).toBe(200);
    expect(await statusOf(route, '2026-10-19')).toBe(200);
    expect(await statusOf(route, '2026-10-20')).toBe(400);
    expect(await defaultDate(route)).toBe('2026-10-12');
  });

  it.each([
    ['夏時間の終わり（25時間の日）', '2026-10-30', '2026-11-06', '2026-11-07'],
    ['夏時間の始まり（23時間の日）', '2026-03-06', '2026-03-13', '2026-03-14'],
  ])('TZ=America/New_York の%sをまたいでも、7 日先までを通す', async (_name, today, last, next) => {
    vi.stubEnv('TZ', 'America/New_York');
    vi.setSystemTime(new Date(`${today}T12:00:00+09:00`));

    expect(await statusOf(route, last)).toBe(200);
    expect(await statusOf(route, next)).toBe(400);
  });

  it.each([
    ['うるう年の 2 月末', '2028-02-25', '2028-03-03', '2028-03-04'],
    ['平年の 2 月末', '2026-02-25', '2026-03-04', '2026-03-05'],
  ])('%sをまたいでも、7 日後までを通す', async (_name, today, edge, outside) => {
    vi.setSystemTime(new Date(`${today}T00:00:00+09:00`));

    expect(await statusOf(route, edge)).toBe(200);
    expect(await statusOf(route, outside)).toBe(400);
  });

  it('date を省略した要求の処理中に日本時間の 0 時を過ぎても通る', async () => {
    const midnight = new Date('2026-10-12T00:00:00+09:00').getTime();
    const FakeDate = Date;
    const statuses: number[] = [];

    // 現在時刻を読むたびに 1ms 進む時計で、0 時をまたぐ位置を 1 回ずつずらす
    for (let start = midnight - 20; start <= midnight; start++) {
      let tick = start;
      vi.stubGlobal(
        'Date',
        class extends FakeDate {
          constructor(...args: [] | [string | number | Date]) {
            super(args.length === 0 ? tick++ : args[0]);
          }
        },
      );
      statuses.push((await call(route, VALID)).status);
    }

    expect(statuses).toEqual(Array(21).fill(200));
  });

  it('2 月 29 日は、うるう年だけ通る', async () => {
    vi.setSystemTime(new Date('2028-02-25T12:00:00+09:00'));
    expect(await statusOf(route, '2028-02-29')).toBe(200);

    vi.setSystemTime(new Date('2026-02-25T12:00:00+09:00'));
    const response = await call(route, { ...VALID, date: '2026-02-29' });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(FORMAT_ERROR);
  });

  it.each([
    '2026-10-12T00:00:00Z',
    '2026-10-5',
    '2026-1-05',
    '2026/10/12',
    ' 2026-10-12',
    '2026-10-12 ',
    '2026-10-12\n',
    '2026-04-31',
    '2026-00-10',
    '2026-13-01',
  ])('日付 %j は、形の誤りとして 400 を返す', async (date) => {
    await expectRejected(await call(route, { ...VALID, date }), FORMAT_ERROR);
  });
});

// 根拠: docs/reference/api-error-handling.md「潮汐とスコアの入力の形」
describe.each(routes)('%s の番号の表記', (...route) => {
  it.each(['100', '999'])('港コード %j は通る', async (portCode) => {
    expect((await call(route, { ...VALID, portCode })).status).toBe(200);
  });

  it.each([' 13', '13 ', '+13', '1.0', '1e1', '0x1', '\n13', '13\r'])(
    '都道府県コード %j は 400 を返す',
    async (prefectureCode) => {
      await expectRejected(
        await call(route, { ...VALID, prefectureCode }),
        'Invalid prefectureCode format',
      );
    },
  );

  it.each([' 2', '2 ', '+2', '2.0', '1e2', '0x2', '\n2', '2\r', '0123', '0000'])(
    '港コード %j は 400 を返す',
    async (portCode) => {
      await expectRejected(await call(route, { ...VALID, portCode }), 'Invalid portCode format');
    },
  );

  // 根拠: 同「エラーの分類と扱い」（正常なエラーの表示は固定の文言）
  it.each([
    ['prefectureCode', 'SENTINEL', 'Invalid prefectureCode format'],
    ['portCode', 'SENTINEL', 'Invalid portCode format'],
    ['date', 'SENTINEL', FORMAT_ERROR],
    ['date', '2099-01-01', RANGE_ERROR],
  ])('%s が %j のとき、400 の本文に送った値を入れない', async (name, value, error) => {
    const response = await call(route, { ...VALID, [name]: value });

    expect(await response.clone().text()).not.toContain(value);
    await expectRejected(response, error);
  });

  it('同じパラメータが重なったら先頭を検査し、その値を上流に渡す', async () => {
    const [, GET, base] = route;
    const get = (query: string) => GET(new NextRequest(`https://app.test${base}${query}`));

    await expectRejected(
      await get('prefectureCode=02&prefectureCode=13&portCode=2'),
      'Invalid prefectureCode format',
    );

    expect((await get('prefectureCode=13&prefectureCode=02&portCode=2')).status).toBe(200);
    expect(new URL(String(upstream.mock.calls[0][0])).searchParams.get('pc')).toBe('13');
  });
});

describe('/api/scores の skipCache と、今日より後の基準時刻', () => {
  const scoresRoute = routes[1];

  it('skipCache=true でも、範囲の外の日付は 400 を返す', async () => {
    await expectRejected(
      await call(scoresRoute, { ...VALID, date: '2026-10-20', skipCache: 'true' }),
      RANGE_ERROR,
    );
  });

  // 根拠: docs/reference/scoring-algorithm.md「基準時刻」（今日以外は JST 9:00、キーは日付だけ）
  it.each(['2026-10-13', '2026-10-19'])(
    '今日より後の %s は JST 9:00 で計算し、キーは日付だけにする',
    async (date) => {
      const response = await call(scoresRoute, { ...VALID, date });

      expect(response.status).toBe(200);
      expect((await response.json()).score.calculatedAt).toBe(`${date}T00:00:00.000Z`);
      const keys = cacheMock.set.mock.calls.map(([key]) => String(key));
      expect(keys).toContain(`score:date:${date}:lat:35.6:lon:139.7:port:2:prefecture:13`);
    },
  );
});

// 絞るのは基準の日付だけで、週と月に含まれる日は絞らない
describe('/api/conditions/tide の range', () => {
  it.each(['week', 'month'])('range=%s の応答に過去の日があっても、そのまま返す', async (range) => {
    const day = { flood: [], edd: [], tide: [] };
    upstream.mockImplementation(async () =>
      Response.json({
        status: 1,
        message: 'success',
        tide: {
          port: { prefecture_code: 13, harbor_code: 2, harbor_namej: '芝浦' },
          chart: { '2026-10-01': day, '2026-10-12': day, '2026-10-31': day },
        },
      }),
    );

    const response = await call(routes[0], { ...VALID, date: '2026-10-12', range });

    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.tides.map((t: { date: string }) => t.date)).toEqual([
      '2026-10-01',
      '2026-10-12',
      '2026-10-31',
    ]);
    expect(new URL(String(upstream.mock.calls[0][0])).searchParams.get('rg')).toBe(range);
  });
});
