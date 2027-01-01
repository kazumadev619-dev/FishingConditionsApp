import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
import { ApiError, ApiErrorType, UnknownPortError } from '@/lib/api/types';
import type { FormattedWeatherData } from '@/lib/openWeatherService';
import type { FormattedTideData } from '@/lib/tideService';
import type { LocationData } from './resolveLocation';

const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

const resolveLocationStub = vi.hoisted(() => vi.fn());
const getCurrentWeatherStub = vi.hoisted(() => vi.fn());
const getTideDataStub = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/logger', () => ({ logger: loggerMock }));
vi.mock('./resolveLocation', () => ({ resolveLocation: resolveLocationStub }));
vi.mock('@/lib/openWeatherService', () => ({ getCurrentWeather: getCurrentWeatherStub }));
vi.mock('@/lib/tideService', () => ({ getTideData: getTideDataStub }));
vi.mock('@/components/organisms/DashboardGrid', () => ({ DashboardGrid: () => null }));

import DashboardPage from './page';

function createWeatherStub(lat: number, lon: number): FormattedWeatherData {
  return {
    coordinates: { lat, lon },
    cityName: 'テスト市',
    country: 'JP',
    temperature: 18,
    feelsLike: 17,
    tempMin: 14,
    tempMax: 21,
    humidity: 60,
    pressure: 1013,
    windSpeed: 2.5,
    windDeg: 180,
    cloudiness: 10,
    visibility: 10000,
    weather: {
      id: 800,
      main: 'Clear',
      description: '晴天',
      icon: '01d',
    },
    sunrise: new Date('2026-11-28T21:30:00Z'),
    sunset: new Date('2026-11-29T07:30:00Z'),
    dataTime: new Date('2026-11-29T00:00:00Z'),
    timezone: 32400,
  };
}

function createTideStub(prefectureCode: string, portCode: string, date: string): FormattedTideData {
  return {
    port: {
      prefecture_code: prefectureCode,
      port_code: portCode,
      port_name: 'テスト港',
    },
    tides: [
      {
        date,
        daily: {
          sun: {
            astro_twilight: ['04:50', '18:00'],
            regular_twilight: ['05:50', '17:00'],
            rise: '06:30',
            midline: '11:30',
            set: '16:30',
          },
          moon: {
            brightness: '50.0',
            age: '14.0',
            title: '大潮',
            rise: '18:00',
            midline: '00:00',
            set: '06:00',
            name: null,
          },
          tide: [{ time: '06:00', unix: 1795813200000, cm: 150 }],
          flood: [{ time: '06:00', unix: 1795813200000, cm: 150 }],
          edd: [{ time: '12:00', unix: 1795834800000, cm: 30 }],
        },
      },
    ],
    dataTime: new Date('2026-11-29T00:00:00Z'),
  };
}

const SHIBAURA_LOCATION: LocationData = {
  id: '11111111-1111-4111-8111-111111111111',
  name: '東京湾（芝浦）',
  latitude: 35.6419,
  longitude: 139.7483,
  prefectureCode: '13',
  portCode: '2',
  source: {
    type: 'coordinates',
    coordinates: { lat: 35.6419, lng: 139.7483, name: '東京湾（芝浦）' },
  },
};

const ENOSHIMA_LOCATION: LocationData = {
  id: '22222222-2222-4222-8222-222222222222',
  name: '江ノ島',
  latitude: 35.3005,
  longitude: 139.4803,
  prefectureCode: '14',
  portCode: '19',
  source: {
    type: 'port',
    portId: '33333333-3333-4333-8333-333333333333',
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  getCurrentWeatherStub.mockImplementation(async (lat: number, lon: number) => ({
    data: createWeatherStub(lat, lon),
    fromCache: false,
  }));
  getTideDataStub.mockImplementation(
    async (prefectureCode: string, portCode: string, date: string) => ({
      data: createTideStub(prefectureCode, portCode, date),
      fromCache: false,
    }),
  );
});

describe('DashboardPage スポット取得ログ（#496, docs/reference/observability.md）', () => {
  // 仕様（#496, docs/reference/observability.md）:
  // - /dashboard の描画で地点が決まった直後（resolveLocation のあと）に logger.info をちょうど 1 行出す
  // - メッセージは Loki クエリ（fishing-infra#6）と一致させるため固定文言 'ダッシュボード地点取得'
  // - 項目は prefectureCode と portCode のみとし、ユーザー ID・メールアドレス・座標などは載せない
  it.each([
    ['東京都・芝浦港', SHIBAURA_LOCATION, { prefectureCode: '13', portCode: '2' }],
    ['神奈川県・江ノ島', ENOSHIMA_LOCATION, { prefectureCode: '14', portCode: '19' }],
  ])(
    '%s を解決したとき、prefectureCode と portCode だけを固定文言で 1 行ログ出力する',
    async (_label, location, expectedFields) => {
      resolveLocationStub.mockResolvedValue(location);

      await DashboardPage({ searchParams: Promise.resolve({}) });

      // 回数の例外（testing-policy 5節）: /dashboard 1回の描画につきスポットログを 1 行だけ出す仕様
      expect(loggerMock.info).toHaveBeenCalledTimes(1);

      const [loggedFields, loggedMessage] = loggerMock.info.mock.calls[0] ?? [];
      expect(loggedMessage).toBe('ダッシュボード地点取得');
      expect(loggedFields).toEqual(expectedFields);
      expect(Object.keys(loggedFields).sort()).toEqual(['portCode', 'prefectureCode']);
    },
  );

  // 仕様（#496, docs/reference/observability.md）: resolveLocation の直後にログを出す
  it('天気の取得に失敗しても、resolveLocation の直後にスポット取得ログが出ている', async () => {
    resolveLocationStub.mockResolvedValue(ENOSHIMA_LOCATION);
    getCurrentWeatherStub.mockRejectedValueOnce(new Error('OpenWeather unavailable'));

    await expect(DashboardPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      'OpenWeather unavailable',
    );

    expect(loggerMock.info).toHaveBeenCalledTimes(1);
    const [loggedFields, loggedMessage] = loggerMock.info.mock.calls[0] ?? [];
    expect(loggedMessage).toBe('ダッシュボード地点取得');
    expect(loggedFields).toEqual({ prefectureCode: '14', portCode: '19' });
    expect(Object.keys(loggedFields).sort()).toEqual(['portCode', 'prefectureCode']);
  });
});

describe('DashboardPage 天気と潮汐の取得（#488）', () => {
  // ページが投げた例外は dashboard/error.tsx が受ける。どの失敗を投げるかが変わると、
  // エラー ID とログに出る理由が変わるので、順番に呼んでいた頃と同じ失敗を投げることを守る
  const weatherError = new Error('weather failed');
  const tideError = new Error('tide failed');
  const render = () => DashboardPage({ searchParams: Promise.resolve({}) });

  beforeEach(() => {
    resolveLocationStub.mockResolvedValue(ENOSHIMA_LOCATION);
  });

  it('天気だけ失敗したら、天気の失敗を投げる', async () => {
    getCurrentWeatherStub.mockRejectedValue(weatherError);

    await expect(render()).rejects.toBe(weatherError);
  });

  it('潮汐だけ失敗したら、潮汐の失敗を投げる', async () => {
    getTideDataStub.mockRejectedValue(tideError);

    await expect(render()).rejects.toBe(tideError);
  });

  it('両方失敗したら、潮汐が先に失敗しても天気の失敗を投げる', async () => {
    getCurrentWeatherStub.mockImplementation(
      () => new Promise((_resolve, reject) => setTimeout(() => reject(weatherError), 10)),
    );
    getTideDataStub.mockRejectedValue(tideError);

    await expect(render()).rejects.toBe(weatherError);
  });

  // 両方を保留にする。片方を待ってからもう片方を呼ぶ直列は、どちらが先でも通らない
  it('天気も潮汐も、相手の応答を待たずに取得を始める', async () => {
    let respond = () => {};
    const responded = new Promise<void>((resolve) => {
      respond = resolve;
    });
    getCurrentWeatherStub.mockImplementation(async (lat: number, lon: number) => {
      await responded;
      return { data: createWeatherStub(lat, lon), fromCache: false };
    });
    getTideDataStub.mockImplementation(
      async (prefectureCode: string, portCode: string, date: string) => {
        await responded;
        return { data: createTideStub(prefectureCode, portCode, date), fromCache: false };
      },
    );

    const rendering = render();

    await vi.waitFor(() => {
      expect(getCurrentWeatherStub).toHaveBeenCalled();
      expect(getTideDataStub).toHaveBeenCalled();
    });
    respond();
    await rendering;
  });
});

// 期待値の出どころは ADR-015 の2節の表（文と再試行）
const TEMPORARY = '一時的に利用できません。時間をおいて、もう一度お試しください。';
const SERVER = 'サーバーで問題が発生しました。';

function expectScreen(html: string, message: string, { retry }: { retry: boolean }) {
  expect(html).toContain(`>${message}</span>`);
  expect(html.includes('>再試行</button>')).toBe(retry);
  // 番号は、応答の instance があるときだけ出す（ADR-015 の2節）。この画面には無い
  expect(html).not.toContain('お問い合わせ番号');
}

describe('DashboardPage 上流の障害（#482, docs/reference/api-error-handling.md）', () => {
  // 仕様: 天気・潮汐の ApiError は異常なエラー。page.tsx で受けて API_ERROR を error ログに残し、
  // 例外を投げずに（dashboard/error.tsx に届けずに）ステータスに合わせた画面を描く
  const weatherError = new ApiError('weather upstream', ApiErrorType.SERVER_ERROR, 503, true);
  const weatherDenied = new ApiError('invalid key', ApiErrorType.CLIENT_ERROR, 401, false);
  const tideError = new ApiError('tide upstream', ApiErrorType.TIMEOUT, 408, true);

  beforeEach(() => {
    resolveLocationStub.mockResolvedValue(ENOSHIMA_LOCATION);
  });

  async function expectApiErrorScreen(logged: ApiError, message: string, retry: boolean) {
    const html = renderToStaticMarkup(await DashboardPage({ searchParams: Promise.resolve({}) }));

    expectScreen(html, message, { retry });
    // 上流の message は画面に出さない
    expect(html).not.toContain(logged.message);
    // 回数の例外（testing-policy 5節）: 1回の障害につき error ログは 1 行（通知の対象になる）
    expect(loggerMock.error).toHaveBeenCalledTimes(1);
    expect(loggerMock.error.mock.calls[0]?.[0]).toMatchObject({
      type: 'API_ERROR',
      errorType: logged.type,
      statusCode: logged.statusCode,
      message: logged.message,
      endpoint: '/dashboard',
    });
  }

  it.each([
    { label: '天気の 503', weather: weatherError, message: TEMPORARY, retry: true },
    { label: '天気の 500', weather: weatherDenied, message: SERVER, retry: false },
  ])('両方が失敗したら、ログも画面も天気に合わせる（$label）', async (row) => {
    getCurrentWeatherStub.mockRejectedValue(row.weather);
    getTideDataStub.mockRejectedValue(tideError);

    await expectApiErrorScreen(row.weather, row.message, row.retry);
  });

  // 仕様: ADR-014 の4節の表。500 は待っても直らないので再試行を出さない。上流の 408 は 502 とする。
  // 「API キーの設定なし」は表に無い。待っても直らないので 500 と同じ画面にする
  // （docs/reference/api-error-handling.md の「`/dashboard` のページ全体の失敗」）
  describe.each([
    { side: '天気', stub: getCurrentWeatherStub },
    { side: '潮汐', stub: getTideDataStub },
  ])('$side だけの失敗', ({ stub }) => {
    const { TIMEOUT, NETWORK_ERROR, SERVER_ERROR, RATE_LIMITED, CLIENT_ERROR } = ApiErrorType;

    it.each([
      { label: '時間切れ', type: TIMEOUT, status: 408, message: TEMPORARY, retry: true },
      { label: '通信の失敗', type: NETWORK_ERROR, message: TEMPORARY, retry: true },
      { label: '上流の 500', type: SERVER_ERROR, status: 500, message: TEMPORARY, retry: true },
      { label: '回数の上限', type: RATE_LIMITED, status: 429, message: TEMPORARY, retry: true },
      { label: '上流の 408', type: CLIENT_ERROR, status: 408, message: TEMPORARY, retry: true },
      {
        label: 'API キーを断られた',
        type: CLIENT_ERROR,
        status: 401,
        message: SERVER,
        retry: false,
      },
      { label: '送り方を断られた', type: CLIENT_ERROR, status: 400, message: SERVER, retry: false },
      { label: 'API キーの設定なし', type: CLIENT_ERROR, message: SERVER, retry: false },
    ])(
      '$label は、API_ERROR のログと、決まりのステータスに合わせた画面になる',
      async ({ type, status, message, retry }) => {
        const error = new ApiError('upstream text', type, status);
        stub.mockRejectedValue(error);

        await expectApiErrorScreen(error, message, retry);
      },
    );
  });

  // #479: UnknownPortError は想定外。error.tsx に任せる
  it('ApiError でない失敗は、API_ERROR を残さずにそのまま投げる', async () => {
    const unknownPort = new UnknownPortError();
    getTideDataStub.mockRejectedValue(unknownPort);

    await expect(DashboardPage({ searchParams: Promise.resolve({}) })).rejects.toBe(unknownPort);
    expect(loggerMock.error).not.toHaveBeenCalled();
  });

  // 理由は天気を優先する（#488）。天気が想定外なら、潮汐が ApiError でも投げる
  it('天気が想定外で潮汐が ApiError なら、天気の失敗を投げる', async () => {
    const unexpected = new Error('bug');
    getCurrentWeatherStub.mockRejectedValue(unexpected);
    getTideDataStub.mockRejectedValue(tideError);

    await expect(DashboardPage({ searchParams: Promise.resolve({}) })).rejects.toBe(unexpected);
    expect(loggerMock.error).not.toHaveBeenCalled();
  });
});

// 仕様（#482 の3、docs/reference/api-error-handling.md の DB を使う入口 10）
describe('DashboardPage 地点の解決の DB 障害', () => {
  const render = () => DashboardPage({ searchParams: Promise.resolve({ portId: 'any' }) });

  it('DB_ERROR のログと再試行の画面になる', async () => {
    resolveLocationStub.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('db-host unreachable', {
        code: 'P1001',
        clientVersion: 'test',
      }),
    );

    const html = renderToStaticMarkup(await render());

    expectScreen(html, TEMPORARY, { retry: true });
    expect(html).not.toContain('db-host');
    // 回数の例外（testing-policy 5節）: 1回の障害につき error ログは 1 行（通知の対象になる）
    expect(loggerMock.error).toHaveBeenCalledTimes(1);
    expect(loggerMock.error.mock.calls[0]?.[0]).toMatchObject({
      type: 'DB_ERROR',
      code: 'P1001',
      endpoint: '/dashboard',
    });
  });

  it('DB 障害でない失敗は、DB_ERROR を残さずにそのまま投げる', async () => {
    const unexpected = new Error('bug');
    resolveLocationStub.mockRejectedValue(unexpected);

    await expect(render()).rejects.toBe(unexpected);
    expect(loggerMock.error).not.toHaveBeenCalled();
  });
});

// 仕様（ADR-015 の4節）: 頼まれた場所を読めなかったら、別の場所の結果は出さない
describe('DashboardPage 頼まれた場所を読めないとき', () => {
  it.each([
    ['rate-limited', '回数が多すぎます。しばらく時間をおいて、もう一度お試しください。'],
    ['unreadable', 'この場所を表示できませんでした。'],
  ])(
    '%s なら、文だけを出し、天気も潮汐も取りに行かず、info も error も残さない',
    async (failure, message) => {
      resolveLocationStub.mockResolvedValue(failure);

      const html = renderToStaticMarkup(
        await DashboardPage({ searchParams: Promise.resolve({ portId: 'any' }) }),
      );

      expectScreen(html, message, { retry: false });
      // 回数の例外（testing-policy 5節）: 天気の呼び出しには回数の上限がある。出さない結果のために使わない
      expect(getCurrentWeatherStub).not.toHaveBeenCalled();
      expect(getTideDataStub).not.toHaveBeenCalled();
      // 地点が決まっていないので、スポットの記録は出さない（docs/reference/observability.md）。
      // 読めなかった理由のログは resolveLocation が残す。ここで error を足すと二重になる
      expect(loggerMock.info).not.toHaveBeenCalled();
      expect(loggerMock.error).not.toHaveBeenCalled();
    },
  );
});
