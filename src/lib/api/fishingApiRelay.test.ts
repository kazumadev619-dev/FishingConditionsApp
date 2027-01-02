import { createHmac } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
} from 'node:http';
import {
  type AddressInfo,
  createServer as createTcpServer,
  type Socket,
  type Server as TcpServer,
} from 'node:net';
import { gzipSync } from 'node:zlib';
import { trace } from '@opentelemetry/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/lib/logger';
import type { withUserRateLimit } from '@/lib/rateLimit';
import { relayToFishingApi } from './fishingApiRelay';

// 期待値の出どころ: issue #536、ADR-014、docs/reference/api-error-handling.md#fishing-apigoへの中継。
// 差し替えるのは外へ出る fetch、ログ、今のスパン（SDK の有無）だけ。

vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const USER_ID = '0b8f3c1e-5a2d-4f7b-9c10-2d6e8a4b7f01';
const SECRET = 'test-only-internal-token-secret-0123456789';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const GO_INSTANCE = '/errors/0af7651916cd43dd8448eb211c80319c';
const PROBLEM = { 'content-type': 'application/problem+json' };
const TITLES: Record<number, string> = {
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv('INTERNAL_TOKEN_SECRET', SECRET);
  vi.stubEnv('FISHING_API_BASE_URL', 'http://fishing-api.test');
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

const relayWeather = (userId = USER_ID) =>
  relayToFishingApi({ userId, endpoint: '/api/weather' }, (go) =>
    go.GET('/api/weather', { params: { query: { lat: 35, lon: 139 } } }),
  );

const sentRequest = () => {
  const [input, init] = fetchMock.mock.calls[0] ?? [];
  return new Request(input as Request, init);
};

const goResponds = (status: number, body: string, headers: Record<string, string> = {}) =>
  fetchMock.mockImplementation(
    async () =>
      new Response(body, {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
      }),
  );

const loggedText = () => JSON.stringify(vi.mocked(logger.error).mock.calls);

const activeTrace = (traceId = TRACE_ID) =>
  vi
    .spyOn(trace, 'getActiveSpan')
    .mockReturnValue(trace.wrapSpanContext({ traceId, spanId: '00f067aa0ba902b7', traceFlags: 1 }));

/**
 * Next が作った本文を確かめて、番号を返す。項目はこの4つだけ（内部の文を足さない）で、
 * エラーログの番号（reference）と同じになる（ADR-014 の2節）
 */
async function expectProblem(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  const body = await response.json();
  expect(body).toEqual({
    type: 'about:blank',
    title: TITLES[status],
    status,
    instance: expect.stringMatching(/^\/errors\/[A-Za-z0-9_-]{1,128}$/),
  });
  const reference = String(body.instance).slice('/errors/'.length);
  expect(logger.error).toHaveBeenCalledTimes(1);
  expectErrorLog({ reference });
  return reference;
}

const expectErrorLog = (fields: Record<string, unknown>) =>
  expect(logger.error).toHaveBeenCalledWith(
    expect.objectContaining({ endpoint: '/api/weather', ...fields }),
    expect.any(String),
  );

describe('Go への要求（#536）', () => {
  it.each([USER_ID, '7c2a9d40-1e6b-4a35-8f92-b5c0d3e1a642'])(
    'その利用者（%s）の内部トークンを X-Internal-Token に付ける',
    async (userId) => {
      goResponds(200, '{}');

      await relayWeather(userId);

      const request = sentRequest();
      expect(request.url).toBe('http://fishing-api.test/api/weather?lat=35&lon=139');
      const payload = request.headers.get('x-internal-token')?.split('.')[1] ?? '';
      expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toMatchObject({
        sub: userId,
      });
      expect(request.headers.has('authorization')).toBe(false);
    },
  );

  // 追うと、内部トークンを付けた要求が別の接続先へ出る
  it('リダイレクトは追わない', async () => {
    goResponds(302, '', { location: 'http://elsewhere.test/' });

    const response = await relayWeather();

    expect(fetchMock.mock.calls[0]?.[1]?.redirect).toBe('manual');
    expect(response.status).toBe(500);
  });
});

describe('200・400 と、決まりの形の 5xx はそのまま返す（#536、ADR-014）', () => {
  it.each([200, 400, 500, 502, 503, 504])('%i', async (status) => {
    // 整形し直したら分かるように、空白と順序に癖のある本文にする
    const body = `{ "z": ${status},  "instance": "${GO_INSTANCE}", "a": "本文" }`;
    goResponds(status, body, {
      ...PROBLEM,
      'cache-control': 'private, max-age=7',
      'x-go-internal': 'x',
    });

    const response = await relayWeather();

    expect(response.status).toBe(status);
    expect(await response.text()).toBe(body);
    expect(response.headers.get('cache-control')).toBe('private, max-age=7');
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.has('x-go-internal')).toBe(false);
  });

  // ADR-014 の2節: 待つ時間が分かる 503 には Retry-After を付ける。決まりの形なら本文ごと通す
  it.each(['120', 'Wed, 21 Oct 2026 07:28:00 GMT'])(
    '503 の Retry-After（%s）は、本文と一緒にそのまま通す',
    async (value) => {
      const body = JSON.stringify({ instance: GO_INSTANCE });
      goResponds(503, body, { ...PROBLEM, 'retry-after': value });

      const response = await relayWeather();

      expect(response.headers.get('retry-after')).toBe(value);
      expect(await response.text()).toBe(body);
    },
  );

  it('Go が Cache-Control を付けなければ、足さない', async () => {
    goResponds(200, '{}');

    expect((await relayWeather()).headers.has('cache-control')).toBe(false);
  });

  // api-error-handling.md: 異常なエラーは error を残し、正常なエラーは残さない
  it.each([200, 400])('%i は error ログを出さない', async (status) => {
    goResponds(status, '{}');

    await relayWeather();

    expect(logger.error).not.toHaveBeenCalled();
  });

  // 画面の番号（Go の instance）から、Next のログも引ける
  it.each([500, 502, 503, 504])(
    '%i は、ルートと Go のステータスと Go の番号を error ログに残す',
    async (status) => {
      activeTrace();
      goResponds(
        status,
        JSON.stringify({ instance: GO_INSTANCE, detail: 'go-body-marker' }),
        PROBLEM,
      );

      await relayWeather();

      expect(vi.mocked(logger.error).mock.calls).toEqual([
        [
          {
            type: 'API_ERROR',
            endpoint: '/api/weather',
            goStatus: status,
            reference: GO_INSTANCE.slice('/errors/'.length),
          },
          expect.any(String),
        ],
      ]);
    },
  );
});

// api-error-handling.md の Fishing-api（Go）への中継の表: 決まりの形でない 5xx は、ステータスと Retry-After を残して
// 本文を作り直す。番号は、読めれば Go のもの、読めなければ Next のもの。Go の本文はログに書かない
describe('決まりの形でない Go の 5xx は、本文を作り直す（ADR-014）', () => {
  const statuses = [500, 502, 503, 504];
  const goNumber = GO_INSTANCE.slice('/errors/'.length);

  describe.each(statuses)('%i', (status) => {
    it.each([
      ['古い JSON', 'application/json', '{"error":"go-body-marker"}'],
      ['HTML', 'text/html', '<p>go-body-marker</p>'],
      ['空の本文', 'text/plain', ''],
      ['JSON でない problem+json', 'application/problem+json', 'go-body-marker'],
      ['null', 'application/problem+json', 'null'],
      ['instance が無い', 'application/problem+json', '{"detail":"go-body-marker"}'],
      ['instance が数値', 'application/problem+json', '{"instance":12}'],
      ['instance が配列', 'application/problem+json', '{"instance":["/errors/go-body-marker"]}'],
      [
        'instance の前に余分',
        'application/problem+json',
        '{"instance":"/x/errors/go-body-marker"}',
      ],
      [
        'instance の後ろに余分',
        'application/problem+json',
        '{"instance":"/errors/go-body-marker/x"}',
      ],
      ['番号が空', 'application/problem+json', '{"instance":"/errors/"}'],
      ['番号に改行', 'application/problem+json', '{"instance":"/errors/go-body-marker\\n"}'],
      ['番号が129文字', 'application/problem+json', `{"instance":"/errors/${'a'.repeat(129)}"}`],
    ])('%s なら、Next の番号にする', async (_label, contentType, goBody) => {
      activeTrace();
      goResponds(status, goBody, { 'content-type': contentType, 'cache-control': 'public' });

      const response = await relayWeather();

      expect(response.headers.has('cache-control')).toBe(false);
      expect(response.headers.has('retry-after')).toBe(false);
      expect(await expectProblem(response, status)).toBe(TRACE_ID);
      expect(loggedText()).not.toMatch(/go-body-marker|aaaaaaaa/);
    });

    it.each(['application/json', 'text/plain'])(
      '形が %s でも、Go の番号が正しければ残す',
      async (contentType) => {
        activeTrace();
        goResponds(status, JSON.stringify({ instance: GO_INSTANCE, error: 'go-body-marker' }), {
          'content-type': contentType,
        });

        expect(await expectProblem(await relayWeather(), status)).toBe(goNumber);
        expect(loggedText()).not.toContain('go-body-marker');
      },
    );

    it('Retry-After は残す', async () => {
      goResponds(status, '{}', { 'retry-after': '120', allow: 'GET' });

      const { headers } = await relayWeather();

      expect(headers.get('retry-after')).toBe('120');
      expect(headers.has('allow')).toBe(false);
    });

    it.each([
      ['not_problem_json', 'application/json', JSON.stringify({ instance: GO_INSTANCE })],
      ['no_valid_instance', 'application/problem+json', '{}'],
    ])('ログには、ステータスと作り直した理由（%s）を残す', async (rebuilt, contentType, body) => {
      activeTrace();
      goResponds(status, body, { 'content-type': contentType });

      await relayWeather();

      expect(vi.mocked(logger.error).mock.calls).toEqual([
        [
          {
            type: 'API_ERROR',
            endpoint: '/api/weather',
            goStatus: status,
            reference: rebuilt === 'not_problem_json' ? goNumber : TRACE_ID,
            rebuilt,
          },
          expect.any(String),
        ],
      ]);
    });
  });

  it('番号が128文字なら、Go の番号を通す', async () => {
    const instance = `/errors/${'a'.repeat(128)}`;
    goResponds(500, JSON.stringify({ instance }), PROBLEM);

    expect((await (await relayWeather()).json()).instance).toBe(instance);
  });
});

// 期待値の出どころ: ADR-014 の 2・4節と「結果」、api-error-handling.md の中継の表
describe('Go の 4xx は、そのまま返す（ADR-014、#583）', () => {
  const statuses = [404, 405, 409, 413, 422, 429];
  const problemJson = { 'content-type': 'application/problem+json' };

  it.each(statuses)('%i の problem+json は、バイト列もステータスも変えない', async (status) => {
    // 読み直して作り直すと変わるバイト列（BOM、癖のある空白、UTF-8 でないバイト）
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(`{ "status": ${status},  "type": "about:blank" }\r\n`),
      Buffer.from([0xff]),
    ]);
    fetchMock.mockResolvedValue(new Response(bytes, { status, headers: problemJson }));

    const response = await relayWeather();

    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  });

  it.each(statuses)('%i は、決めたヘッダーだけを通す', async (status) => {
    goResponds(status, '{}', {
      ...problemJson,
      'cache-control': 'no-store',
      'retry-after': '30',
      allow: 'GET, HEAD',
      'www-authenticate': 'Bearer realm="internal"',
      location: 'http://elsewhere.test/',
      'set-cookie': 'session=go',
      'content-encoding': 'gzip',
      'content-length': '2',
      'server-timing': 'db;dur=1',
      'access-control-allow-origin': '*',
      'x-go-internal': 'x',
    });

    const response = await relayWeather();

    expect(Object.fromEntries(response.headers)).toEqual({
      'content-type': 'application/problem+json',
      'cache-control': 'no-store',
      'retry-after': '30',
      allow: 'GET, HEAD',
    });
  });

  // ADR-014 の4節: 405 には Allow が要る（HTTP の標準）
  it('405 の Allow は、そのままの文字列で通す', async () => {
    goResponds(405, '{}', { ...problemJson, allow: 'GET, POST' });

    expect((await relayWeather()).headers.get('allow')).toBe('GET, POST');
  });

  // ADR-014 の2節: 待つ時間が分かる 429・503 には Retry-After を付ける（503 は 5xx の節）
  it('429 の Retry-After は、日付の形でもそのままの文字列で通す', async () => {
    const value = 'Wed, 21 Oct 2026 07:28:00 GMT';
    goResponds(429, '{}', { ...problemJson, 'retry-after': value });

    expect((await relayWeather()).headers.get('retry-after')).toBe(value);
  });

  it('Go が Retry-After と Allow を付けなければ、足さない', async () => {
    goResponds(429, '{}', problemJson);

    const { headers } = await relayWeather();

    expect(headers.has('retry-after')).toBe(false);
    expect(headers.has('allow')).toBe(false);
  });
});

// 期待値の出どころ: api-error-handling.md の Fishing-api（Go）への中継の表。4xx はエラーログを出さず、
// problem+json でない 404・405 だけ、5xx と同じ形で残す
describe('Go の 4xx のログ（#583）', () => {
  const respond = (status: number, contentType?: string) =>
    fetchMock.mockImplementation(
      async () =>
        // 本文をバイト列にすると、Response は Content-Type を勝手に足さない
        new Response(Buffer.from('go-body-marker'), {
          status,
          headers: contentType === undefined ? {} : { 'content-type': contentType },
        }),
    );

  describe.each([404, 405])('%i', (status) => {
    it.each([
      undefined,
      '',
      'text/plain; charset=utf-8',
      'application/json',
      'application/problem+jsonx',
      'application/json; profile=application/problem+json',
    ])('Content-Type が %j なら、通してエラーログを残す', async (contentType) => {
      respond(status, contentType);

      const response = await relayWeather();

      expect(response.status).toBe(status);
      expect(await response.text()).toBe('go-body-marker');
      // 項目はこの3つだけ。本文、URL の問い合わせ、トークンは入れない
      expect(vi.mocked(logger.error).mock.calls).toEqual([
        [{ type: 'API_ERROR', endpoint: '/api/weather', goStatus: status }, expect.any(String)],
      ]);
      expect(loggedText()).not.toMatch(/go-body-marker|lat=|lon=/);
      expect(loggedText()).not.toContain(sentRequest().headers.get('x-internal-token'));
    });

    it.each([
      'application/problem+json',
      'application/problem+json; charset=utf-8',
      'application/problem+json ;charset=UTF-8',
      'Application/Problem+JSON',
    ])('Content-Type が %j なら、エラーログを出さない', async (contentType) => {
      respond(status, contentType);

      expect((await relayWeather()).status).toBe(status);
      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  it.each([400, 409, 413, 422, 429])(
    '%i は、problem+json でなくてもエラーログを出さない',
    async (status) => {
      respond(status, 'text/plain');

      await relayWeather();

      expect(logger.error).not.toHaveBeenCalled();
    },
  );
});

// ADR-014 の4節: 内部トークンの 401 と、決まりに無いステータス（403・3xx など）は、画面には 500
describe('それ以外のステータスは 500 にしてログに残す（ADR-014）', () => {
  const goNumber = GO_INSTANCE.slice('/errors/'.length);

  it.each([201, 204, 302, 401, 403, 418, 501, 505])('%i は、Next の番号の 500', async (status) => {
    activeTrace();
    fetchMock.mockImplementation(
      async () => new Response(status === 204 ? null : 'go-body-marker', { status }),
    );

    expect(await expectProblem(await relayWeather(), 500)).toBe(TRACE_ID);
    expectErrorLog({ endpoint: '/api/weather', goStatus: status, errorType: 'SERVER_ERROR' });
    expect(loggedText()).not.toContain('go-body-marker');
  });

  it.each([401, 403])('%i は、Go の番号が読めれば残し、ログにも同じ番号を書く', async (status) => {
    activeTrace();
    goResponds(
      status,
      JSON.stringify({ instance: GO_INSTANCE, detail: 'go-body-marker' }),
      PROBLEM,
    );

    expect(await expectProblem(await relayWeather(), 500)).toBe(goNumber);
    expectErrorLog({ goStatus: status });
    expect(loggedText()).not.toContain('go-body-marker');
  });

  it.each([
    ['JSON でない', '<html>unauthorized</html>'],
    ['空', ''],
    ['instance が無い', '{}'],
    ['instance の形が違う', '{"instance":"http://go-body-marker.internal/errors/abc"}'],
  ])('401 の本文が%sなら、Next の番号にする', async (_label, body) => {
    activeTrace();
    goResponds(401, body, PROBLEM);

    expect(await expectProblem(await relayWeather(), 500)).toBe(TRACE_ID);
    expect(loggedText()).not.toContain('go-body-marker');
  });
});

// 通信の失敗は、起きた時点で時間切れかどうかが決まる。あとから期限を過ぎても 504 にしない
describe('呼び出し側が通信の失敗を受け止めて、期限を過ぎるまで処理を続けたとき', () => {
  it('接続の失敗は 502 のまま', async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const caught = Promise.withResolvers<void>();

    const pending = relayToFishingApi({ userId: USER_ID, endpoint: '/api/weather' }, async (go) => {
      await go
        .GET('/api/weather', { params: { query: { lat: 35, lon: 139 } } })
        .catch(() => undefined);
      caught.resolve();
      await new Promise((resolve) => setTimeout(resolve, 13_000));
    });
    await caught.promise;
    await vi.advanceTimersByTimeAsync(13_000);

    await expectProblem(await pending, 502);
    expectErrorLog({ errorType: 'NETWORK_ERROR' });
  });
});

// ログの retryable は、時間をおけば直りうる 502・504 だけが true（ADR-014 の1節）
describe('ログの retryable', () => {
  it('500 は false', async () => {
    goResponds(403, '{}');

    await relayWeather();

    expectErrorLog({ retryable: false });
  });

  it('502 は true', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await relayWeather();

    expectErrorLog({ retryable: true });
  });

  it('504 は true', async () => {
    vi.useFakeTimers();
    const called = Promise.withResolvers<void>();
    fetchMock.mockImplementation((_input, init) => {
      called.resolve();
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('abort')));
      });
    });

    const pending = relayWeather();
    await called.promise;
    await vi.advanceTimersByTimeAsync(12_000);
    await pending;

    expectErrorLog({ retryable: true });
  });
});

// ADR-014 の2節: 番号は trace_id。トレースを送らない環境でも、必ず作る
describe('Next の番号', () => {
  it('スパンが無ければ、要求ごとに違う32桁の16進', async () => {
    goResponds(403, '{}');

    const first = await (await relayWeather()).json();
    const second = await (await relayWeather()).json();

    expect(first.instance).toMatch(/^\/errors\/[0-9a-f]{32}$/);
    expect(second.instance).not.toBe(first.instance);
  });

  it('無効な trace_id（全部0）は使わない', async () => {
    activeTrace('0'.repeat(32));
    goResponds(403, '{}');

    const { instance } = await (await relayWeather()).json();

    expect(instance).toMatch(/^\/errors\/[0-9a-f]{32}$/);
    expect(instance).not.toBe(`/errors/${'0'.repeat(32)}`);
  });
});

describe('Go に繋がらないとき（ADR 0009）', () => {
  it('接続の失敗は 502 で、原因のコードだけをログに残す', async () => {
    activeTrace();
    const cause = Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });
    fetchMock.mockRejectedValue(new TypeError('fetch-message-marker', { cause }));

    const response = await relayWeather();

    expect(await expectProblem(response, 502)).toBe(TRACE_ID);
    // 例外の文には要求の中身が載りうる
    expect(loggedText()).not.toMatch(/fetch-message-marker|connect refused/);
    expectErrorLog({ errorType: 'NETWORK_ERROR', causeCode: 'ECONNREFUSED' });
  });

  it('本文の読み取り中に切れても 502', async () => {
    fetchMock.mockResolvedValue(
      new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) }), {
        status: 200,
      }),
    );

    await expectProblem(await relayWeather(), 502);
    expectErrorLog({ errorType: 'NETWORK_ERROR' });
  });

  // 中止の合図は init から直接取る。new Request() の signal は、GC が走ると合図を受け取れないことがある
  const hangUntilAborted = (signal: AbortSignal) =>
    new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });

  // ADR-014 の5節: Go の上限（全体で 10 秒）より長く待つ。Next は 12 秒
  it('Go が 10 秒で返す応答は、切らない', async () => {
    vi.useFakeTimers();
    const called = Promise.withResolvers<void>();
    fetchMock.mockImplementation((_input, init) => {
      called.resolve();
      return new Promise((resolve, reject) => {
        setTimeout(() => resolve(new Response('{}', { status: 200 })), 10_000);
        init?.signal?.addEventListener('abort', () => reject(new Error('abort')));
      });
    });

    const pending = relayWeather();
    await called.promise;
    await vi.advanceTimersByTimeAsync(10_000);

    expect((await pending).status).toBe(200);
  });

  it('12 秒で打ち切り、504', async () => {
    activeTrace();
    vi.useFakeTimers();
    // 期限のタイマーは呼び出しの直前に始まる。呼ばれてから時間を進める
    const called = Promise.withResolvers<void>();
    fetchMock.mockImplementation((_input, init) => {
      called.resolve();
      return hangUntilAborted(init?.signal as AbortSignal);
    });

    let response: Response | undefined;
    const pending = relayWeather().then((r) => {
      response = r;
    });
    await called.promise;
    await vi.advanceTimersByTimeAsync(11_999);
    expect(response).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect(await expectProblem(response as Response, 504)).toBe(TRACE_ID);
    expectErrorLog({ errorType: 'TIMEOUT' });
  });

  it('ヘッダーのあと本文が止まっても、期限で 504', async () => {
    vi.useFakeTimers();
    const called = Promise.withResolvers<void>();
    fetchMock.mockImplementation(async (_input, init) => {
      called.resolve();
      const signal = init?.signal as AbortSignal;
      return new Response(
        new ReadableStream({
          start: (c) => signal.addEventListener('abort', () => c.error(signal.reason)),
        }),
        { status: 200 },
      );
    });

    const pending = relayWeather();
    await called.promise;
    await vi.advanceTimersByTimeAsync(12_000);

    expect((await pending).status).toBe(504);
    expectErrorLog({ errorType: 'TIMEOUT' });
  });

  // 二重の呼び出しで上流の消費を増やさない
  it('やり直さない', async () => {
    goResponds(503, '{}');

    await relayWeather();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('設定が無いときは、Go を呼ばず 500 にしてログに残す（ADR-014）', () => {
  it.each(['INTERNAL_TOKEN_SECRET', 'FISHING_API_BASE_URL'])('%s が無い', async (name) => {
    vi.stubEnv(name, undefined);

    const response = await relayWeather();
    const text = await response.clone().text();

    await expectProblem(response, 500);
    expect(text).not.toContain(name);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(loggedText()).toContain(name);
  });
});

describe('鍵や接続先の値が不正でも、Go を呼ばず 500 にする（ADR-014）', () => {
  it.each([
    ['INTERNAL_TOKEN_SECRET', 'short-key-marker-0123456789abcd'], // 31 バイト
    ['FISHING_API_BASE_URL', '   '],
    ['FISHING_API_BASE_URL', 'fishing-api.test:8080'],
    ['FISHING_API_BASE_URL', '/relative-marker'],
    ['FISHING_API_BASE_URL', 'ftp://ftp-marker.test'],
    ['FISHING_API_BASE_URL', 'http://user:password-marker@fishing-api.test'],
    ['FISHING_API_BASE_URL', 'http://user-marker@fishing-api.test'],
    ['FISHING_API_BASE_URL', 'http://:password-marker@fishing-api.test'],
    // 以下は URL としては解釈できるが、パスを後ろにつなぐと壊れる
    ['FISHING_API_BASE_URL', 'http://space-marker.test '],
    ['FISHING_API_BASE_URL', ' http://space-marker.test'],
    ['FISHING_API_BASE_URL', 'http://newline-marker.test\n'],
    ['FISHING_API_BASE_URL', 'http://fishing-api.test\nhttp://evil-marker.test'],
    ['FISHING_API_BASE_URL', 'http://tab-marker.test\t'],
    ['FISHING_API_BASE_URL', 'http://control-marker.test\u0001'],
    ['FISHING_API_BASE_URL', 'http://fishing-api.test?token=query-marker'],
    ['FISHING_API_BASE_URL', 'http://empty-query-marker.test?'],
    ['FISHING_API_BASE_URL', 'http://fishing-api.test#fragment-marker'],
    ['FISHING_API_BASE_URL', 'http://empty-fragment-marker.test#'],
  ])('%s = %j', async (name, value) => {
    vi.stubEnv(name, value);

    const response = await relayWeather();

    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    const body = await response.text();
    expect(body).not.toContain(name);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(loggedText()).toContain(name);
    // 設定の値は、応答にもログにも出さない
    if (value.trim()) expect(`${body}${loggedText()}`).not.toContain(value);
  });
});

// api-error-handling.md: コードの誤りは想定外。通信の失敗（502）にせず、投げて 500 にする
describe('呼び出し側の誤りは、そのまま投げる（#536）', () => {
  const options = { userId: USER_ID, endpoint: '/api/weather' };
  const bug = new TypeError('caller-bug');

  it('Go を呼ばなかった', async () => {
    await expect(relayToFishingApi(options, async () => {})).rejects.toThrow('not called');
  });

  it('呼ぶ前に例外', async () => {
    await expect(
      relayToFishingApi(options, async () => {
        throw bug;
      }),
    ).rejects.toBe(bug);
  });

  it('応答を受けたあとに例外', async () => {
    goResponds(200, '{}');

    await expect(
      relayToFishingApi(options, async (go) => {
        await go.GET('/api/weather', { params: { query: { lat: 35, lon: 139 } } });
        throw bug;
      }),
    ).rejects.toBe(bug);
  });

  it.each(['', '  '])('userId が %j なら、Go を呼ばない', async (userId) => {
    await expect(relayWeather(userId)).rejects.toThrow('userId');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// #537 の Route Handler は withUserRateLimit の中から返す。型が合わなければ type-check が落ちる
void ((limit: typeof withUserRateLimit) =>
  limit('weather', (userId) =>
    relayToFishingApi({ userId, endpoint: '/api/weather' }, (go) =>
      go.GET('/api/weather', { params: { query: { lat: 35, lon: 139 } } }),
    ),
  ));

describe('期限のタイマーは残さない（#536）', () => {
  it.each([
    ['成功', () => goResponds(200, '{}')],
    ['接続の失敗', () => fetchMock.mockRejectedValue(new TypeError('fetch failed'))],
  ])('%s のあと', async (_name, arrange) => {
    vi.useFakeTimers();
    arrange();

    await relayWeather();

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('応答とログに秘密を出さない', () => {
  it('Go の 401 でも、鍵・トークン・Go の本文は応答とログに入らない', async () => {
    goResponds(401, '{"error":"go-body-marker"}');

    const response = await relayWeather();

    const token = sentRequest().headers.get('x-internal-token') ?? '';
    const output = `${await response.text()}${loggedText()}`;
    expect(token).not.toBe('');
    expect(output).not.toContain(token);
    expect(output).not.toContain(SECRET);
    expect(output).not.toContain('go-body-marker');
  });
});

/**
 * 中継の反証テスト（#536、実装者とは別のエージェントが作成）。
 * 期待値の出どころ: issue #536、Fishing-api の ADR 0009「内部トークン」「中継の失敗と戻し方」、
 * docs/reference/api-error-handling.md#fishing-apigoへの中継。
 * Next が作る本文とステータスは ADR-014。
 */
describe('反証: Go への中継（#536）', () => {
  const USER_A = '0b8f3c1e-5a2d-4f7b-9c10-2d6e8a4b7f01';
  const USER_B = '7c2a9d40-1e6b-4a35-8f92-b5c0d3e1a642';
  const SECRET = 'test-only-internal-token-secret-0123456789';

  const servers: Server[] = [];

  beforeEach(() => {
    // ファイルの先頭の beforeEach が差し替えた fetch を、実物に戻す
    vi.unstubAllGlobals();
    vi.stubEnv('INTERNAL_TOKEN_SECRET', SECRET);
    vi.stubEnv('FISHING_API_BASE_URL', 'http://fishing-api.test');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.resetAllMocks();
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  const relay = (userId = USER_A) =>
    relayToFishingApi({ userId, endpoint: '/api/weather' }, (go) =>
      go.GET('/api/weather', { params: { query: { lat: 35, lon: 139 } } }),
    );

  const loggedText = () =>
    JSON.stringify([logger.info, logger.warn, logger.error].map((f) => vi.mocked(f).mock.calls));

  const claims = (token: string) =>
    JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as {
      sub: string;
      iat: number;
      exp: number;
    };

  const tokenOf = (input: RequestInfo | URL, init?: RequestInit) =>
    new Request(input, init).headers.get('x-internal-token') ?? '';

  async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  // fetch を差し替えず、実際の HTTP で確かめる
  describe('実際の HTTP サーバーを相手にした中継', () => {
    it.each([301, 302, 303, 307, 308])(
      '%i のリダイレクト先には、要求もトークンも届かない',
      async (status) => {
        const leaked: unknown[] = [];
        const elsewhere = await listen((req, res) => {
          leaked.push(req.headers);
          res.end('{}');
        });
        const go = await listen((_req, res) => {
          res.writeHead(status, { location: `${elsewhere}/steal` }).end();
        });
        vi.stubEnv('FISHING_API_BASE_URL', go);

        const response = await relay();

        expect(response.status).toBe(500);
        expect(response.headers.has('location')).toBe(false);
        expect(leaked).toEqual([]);
      },
    );

    it('Go が受け取るトークンは、その利用者のもので、鍵の署名が合う', async () => {
      let received: IncomingMessage | undefined;
      const go = await listen((req, res) => {
        received = req;
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      });
      vi.stubEnv('FISHING_API_BASE_URL', go);

      await relay(USER_B);

      expect(received?.method).toBe('GET');
      expect(received?.url).toBe('/api/weather?lat=35&lon=139');
      const token = String(received?.headers['x-internal-token']);
      const [header, payload, signature] = token.split('.');
      expect(signature).toBe(
        createHmac('sha256', SECRET).update(`${header}.${payload}`).digest('base64url'),
      );
      expect(claims(token).sub).toBe(USER_B);
    });

    it('UTF-8 でない本文も、バイト列のまま返す', async () => {
      const bytes = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x7b, 0x0d, 0x0a]);
      const go = await listen((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(bytes);
      });
      vi.stubEnv('FISHING_API_BASE_URL', go);

      const response = await relay();

      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    });

    // 解いた本文に Content-Encoding を付けたまま返すと、ブラウザが読めない
    it('圧縮された本文は、画面が読める形で返す', async () => {
      const body = '{"a":"本文"}';
      const go = await listen((_req, res) => {
        res
          .writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' })
          .end(gzipSync(body));
      });
      vi.stubEnv('FISHING_API_BASE_URL', go);

      const response = await relay();

      expect(response.headers.has('content-encoding')).toBe(false);
      expect(response.headers.has('content-length')).toBe(false);
      expect(await response.text()).toBe(body);
    });

    // 4xx のヘッダーが先に届いていても、本文が欠けたら Go の応答として返さない
    it.each([200, 429])(
      '%i の本文の途中で接続が切れたら、欠けた本文を返さず 502',
      async (status) => {
        const go = await listen((_req, res) => {
          res.writeHead(status, {
            'content-type': 'application/problem+json',
            'content-length': '100',
            'retry-after': '30',
          });
          res.write('{"partial-marker":', () => res.destroy());
        });
        vi.stubEnv('FISHING_API_BASE_URL', go);

        const response = await relay();

        expect(response.status).toBe(502);
        expect(response.headers.has('retry-after')).toBe(false);
        const body = await response.text();
        expect(JSON.parse(body)).toMatchObject({ status: 502 });
        expect(body).not.toContain('partial-marker');
      },
    );

    it('閉じたポートは 502 で、原因のコードを残す', async () => {
      const go = await listen(() => {});
      const server = servers.pop() as Server;
      await new Promise((resolve) => server.close(resolve));
      vi.stubEnv('FISHING_API_BASE_URL', go);

      const response = await relay();

      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ status: 502 });
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ causeCode: 'ECONNREFUSED' }),
        expect.any(String),
      );
    });
  });

  describe('内部トークンは要求ごとに作る（ADR 0009）', () => {
    // 利用者ごとにトークンを使い回すと、60 秒を過ぎて Go が 401 にする
    it('同じ利用者でも、61 秒後の要求には新しいトークンを付ける', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const tokens: string[] = [];
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        tokens.push(tokenOf(input, init));
        return new Response('{}');
      });

      vi.setSystemTime(new Date('2026-12-06T00:00:00Z'));
      await relay();
      vi.setSystemTime(new Date('2026-12-06T00:01:01Z'));
      await relay();

      expect(tokens.map((t) => claims(t).iat)).toEqual([1796515200, 1796515261]);
      expect(tokens.map((t) => claims(t).exp)).toEqual([1796515260, 1796515321]);
    });

    // ADR 0009: iat は発行時刻、exp は 60 秒後。秒の端数で iat が未来にならない
    it('秒の端数があっても、iat は未来にせず、exp との差は 60 秒', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-06T00:00:00.999Z'));
      let token = '';
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        token = tokenOf(input, init);
        return new Response('{}');
      });

      await relay();

      expect(claims(token)).toMatchObject({ iat: 1796515200, exp: 1796515260 });
    });

    it('同時の要求で、利用者と応答が入れ替わらない', async () => {
      // B の応答を先に返し、A をあとから返す
      const releaseA = Promise.withResolvers<void>();
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const { sub } = claims(tokenOf(input, init));
        if (sub === USER_A) await releaseA.promise;
        return new Response(sub, { status: sub === USER_A ? 200 : 400 });
      });

      const a = relay(USER_A);
      const b = await relay(USER_B);
      releaseA.resolve();
      const resultA = await a;

      expect([b.status, await b.text()]).toEqual([400, USER_B]);
      expect([resultA.status, await resultA.text()]).toEqual([200, USER_A]);
    });
  });

  describe('期限は要求ごとに、本文まで含めて 12 秒', () => {
    // 中止の合図は init から直接取る。new Request() の signal は、GC が走ると合図を受け取れないことがある
    const stalledBody = (signal: AbortSignal) =>
      new ReadableStream({
        start: (c) => signal.addEventListener('abort', () => c.error(signal.reason)),
      });

    it('ヘッダーが 6 秒で届いても、期限は延びず、開始から 12 秒で 504', async () => {
      vi.useFakeTimers();
      const called = Promise.withResolvers<void>();
      vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
        const signal = init?.signal as AbortSignal;
        called.resolve();
        await new Promise((resolve) => setTimeout(resolve, 6_000));
        return new Response(stalledBody(signal));
      });

      let status: number | undefined;
      const pending = relay().then((r) => {
        status = r.status;
      });
      await called.promise;
      await vi.advanceTimersByTimeAsync(12_000);

      expect(status).toBe(504);
      await pending;
    });

    it('先の要求の時間切れは、あとの要求を打ち切らない', async () => {
      vi.useFakeTimers();
      let called = Promise.withResolvers<void>();
      vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
        const signal = init?.signal as AbortSignal;
        called.resolve();
        return new Response(stalledBody(signal));
      });
      const status: Record<string, number> = {};
      const start = (name: string) =>
        relay().then((r) => {
          status[name] = r.status;
        });

      const first = start('first');
      await called.promise;
      await vi.advanceTimersByTimeAsync(5_000);
      called = Promise.withResolvers<void>();
      const second = start('second');
      await called.promise;

      await vi.advanceTimersByTimeAsync(7_000);
      expect(status).toEqual({ first: 504 });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(status).toEqual({ first: 504, second: 504 });
      await Promise.all([first, second]);
    });
  });

  describe('画面へ返すもの', () => {
    // ADR-014: 200・400・500・502・503・504 と 404・405・409・413・422・429 のほかは通さず、500
    it.each([204, 206, 304, 401, 402, 403, 418, 499, 505, 599])(
      'ほかのステータス %i は、本文もヘッダーも引き継がず 500',
      async (status) => {
        const nullBody = status === 204 || status === 304;
        vi.stubGlobal(
          'fetch',
          async () =>
            new Response(nullBody ? null : 'go-body-marker', {
              status,
              headers: {
                'cache-control': 'public, max-age=999',
                'set-cookie': 'a=b',
                'retry-after': '30',
                allow: 'GET',
                'www-authenticate': 'Bearer realm="internal"',
              },
            }),
        );

        const response = await relay();

        expect(response.status).toBe(500);
        for (const name of [
          'cache-control',
          'set-cookie',
          'retry-after',
          'allow',
          'www-authenticate',
        ]) {
          expect(response.headers.has(name), name).toBe(false);
        }
        const body = await response.text();
        expect(JSON.parse(body)).toMatchObject({ status: 500 });
        expect(body).not.toContain('go-body-marker');
      },
    );

    it.each([200, 422, 503])(
      '%i のまま返すときも、決めていないヘッダーは通さず、本文に項目を足さない',
      async (status) => {
        let token = '';
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          token = tokenOf(input, init);
          return new Response('{"instance":"/errors/abc"}', {
            status,
            headers: {
              'content-type': 'application/problem+json',
              'set-cookie': 'session=go',
              location: 'http://elsewhere.test/',
              'x-internal-token': token,
              'access-control-allow-origin': '*',
            },
          });
        });

        const response = await relay();

        expect([...response.headers.keys()]).toEqual(['content-type']);
        expect(await response.text()).toBe('{"instance":"/errors/abc"}');
      },
    );

    // ADR-014 で Go の 5xx も problem+json になる。404・405 と違い、形によらずエラーログを残す
    it.each([500, 502, 503, 504])('%i は、problem+json でもエラーログを残す', async (status) => {
      vi.stubGlobal(
        'fetch',
        async () =>
          new Response('{"instance":"/errors/abc"}', {
            status,
            headers: { 'content-type': 'application/problem+json' },
          }),
      );

      expect((await relay()).status).toBe(status);

      expect(vi.mocked(logger.error).mock.calls).toEqual([
        [
          { type: 'API_ERROR', endpoint: '/api/weather', goStatus: status, reference: 'abc' },
          expect.any(String),
        ],
      ]);
    });
  });

  describe('失敗の応答とログに、鍵・トークン・原因の詳細を出さない', () => {
    // 例外には要求の中身が載りうる。残すのは原因のコードだけ
    it('例外の cause に要求のヘッダーが載っていても出さない', async () => {
      let token = '';
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        token = tokenOf(input, init);
        const cause = Object.assign(new Error(`bad header ${token}`), {
          code: 'UND_ERR_SOCKET',
          headers: { 'x-internal-token': token },
        });
        throw Object.assign(new TypeError('fetch failed', { cause }), { request: { token } });
      });

      const response = await relay();

      const output = `${await response.text()}${loggedText()}`;
      expect(token).not.toBe('');
      expect(output).not.toContain(token);
      expect(output).not.toContain(SECRET);
      expect(output).toContain('UND_ERR_SOCKET');
    });
  });
});

/**
 * 中継の失敗の応答の反証テスト（ADR-014、実装者とは別のエージェントが作成）。
 * 期待値の出どころ: ADR-014 の2・4・5節、docs/reference/api-error-handling.md#fishing-apigoへの中継。
 * fetch を差し替えると作れない失敗（範囲外のステータス、壊れた HTTP、途中の切断）を、実際の通信で確かめる。
 */
describe('反証: 中継の失敗の応答（ADR-014）', () => {
  const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
  const GO_NUMBER = '0af7651916cd43dd8448eb211c80319c';
  const PROBLEM = 'application/problem+json';

  const servers: TcpServer[] = [];
  const sockets = new Set<Socket>();

  beforeEach(() => {
    // ファイルの先頭の beforeEach が差し替えた fetch を、実物に戻す
    vi.unstubAllGlobals();
    vi.stubEnv('INTERNAL_TOKEN_SECRET', 'test-only-internal-token-secret-0123456789');
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue(
      trace.wrapSpanContext({ traceId: TRACE_ID, spanId: '00f067aa0ba902b7', traceFlags: 1 }),
    );
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetAllMocks();
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
  });

  async function listen(server: TcpServer) {
    servers.push(server);
    server.on('connection', (socket) => sockets.add(socket));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    vi.stubEnv('FISHING_API_BASE_URL', `http://127.0.0.1:${port}`);
  }

  const goServes = (handler: RequestListener) => listen(createServer(handler));

  const relay = () =>
    relayToFishingApi(
      { userId: '0b8f3c1e-5a2d-4f7b-9c10-2d6e8a4b7f01', endpoint: '/api/weather' },
      (go) => go.GET('/api/weather', { params: { query: { lat: 35, lon: 139 } } }),
    );

  const loggedText = () =>
    JSON.stringify([logger.info, logger.warn, logger.error].map((f) => vi.mocked(f).mock.calls));

  /** Next が作った応答: 項目は4つだけ、Go のヘッダーは無く、ログにも同じ Next の番号がある */
  async function expectNextProblem(response: Response, status: number, title: string) {
    expect(response.status).toBe(status);
    expect(Object.fromEntries(response.headers)).toEqual({ 'content-type': PROBLEM });
    expect(await response.json()).toEqual({
      type: 'about:blank',
      title,
      status,
      instance: `/errors/${TRACE_ID}`,
    });
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ endpoint: '/api/weather', reference: TRACE_ID }),
      expect.any(String),
    );
  }

  describe('実際の通信での失敗（ADR-014）', () => {
    // new Response() は 200〜599 しか作れない。そのまま返そうとすると RangeError になる
    it.each([600, 999])(
      '範囲外のステータス %i も、決まりに無いステータスとして 500',
      async (status) => {
        await goServes((_req, res) =>
          res.writeHead(status, { 'retry-after': '30' }).end('go-marker'),
        );

        await expectNextProblem(await relay(), 500, 'Internal Server Error');

        expect(logger.error).toHaveBeenCalledWith(
          expect.objectContaining({ goStatus: status }),
          expect.any(String),
        );
        expect(loggedText()).not.toContain('go-marker');
      },
    );

    // 解析の失敗の例外は、受け取った生のデータを項目に持つ。相手が要求を写して返すと、トークンも入る
    it('HTTP でない応答は 502 で、受け取ったデータはログに出さない', async () => {
      let token = '';
      await listen(
        createTcpServer((socket) => {
          socket.on('error', () => {});
          socket.once('data', (data) => {
            token = /x-internal-token: (\S+)/i.exec(data.toString())?.[1] ?? '';
            socket.end(`raw-marker ${token}\r\n\r\n`);
          });
        }),
      );

      await expectNextProblem(await relay(), 502, 'Bad Gateway');

      expect(token).not.toBe('');
      expect(loggedText()).not.toContain(token);
      expect(loggedText()).not.toMatch(/raw-marker|127\.0\.0\.1/);
    });

    // 長さの宣言が無い（chunked）応答は、届いた分だけで JSON として読めても、終わりが来なければ欠けている
    it('chunked の 503 が終わる前に切れたら、届いた分が読めても 502 で、Next の番号', async () => {
      await goServes((_req, res) => {
        res.writeHead(503, { 'content-type': PROBLEM, 'retry-after': '30' });
        res.write(`{"instance":"/errors/${GO_NUMBER}"}`, () => res.destroy());
      });

      await expectNextProblem(await relay(), 502, 'Bad Gateway');
      expect(loggedText()).not.toContain(GO_NUMBER);
    });

    it('503 の本文が途中で止まったら、12 秒で 504 にし、届いた分の番号も Retry-After も使わない', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      // ヘッダーが Next に届いてから時計を進める。先に進めると、本文を待つ間の期限を確かめられない
      const headersArrived = Promise.withResolvers<void>();
      const realFetch = fetch;
      vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
        const response = await realFetch(...args);
        headersArrived.resolve();
        return response;
      });
      await goServes((_req, res) => {
        res.writeHead(503, { 'content-type': PROBLEM, 'retry-after': '30' });
        res.write(`{"instance":"/errors/${GO_NUMBER}"}`);
      });

      const pending = relay();
      await headersArrived.promise;
      await vi.advanceTimersByTimeAsync(12_000);

      await expectNextProblem(await pending, 504, 'Gateway Timeout');
      expect(loggedText()).not.toContain(GO_NUMBER);
    });

    it('圧縮され、Content-Type に大文字と charset がある 503 も、決まりの形として通す', async () => {
      const body = `{ "instance": "/errors/${GO_NUMBER}",  "title": "混雑" }`;
      await goServes((_req, res) =>
        res
          .writeHead(503, {
            'content-type': 'Application/Problem+JSON ; charset=UTF-8',
            'content-encoding': 'gzip',
            'retry-after': '30',
          })
          .end(gzipSync(body)),
      );

      const response = await relay();

      expect(response.status).toBe(503);
      expect(await response.text()).toBe(body);
      expect(response.headers.get('retry-after')).toBe('30');
      expect(response.headers.has('content-encoding')).toBe(false);
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(
        { type: 'API_ERROR', endpoint: '/api/weather', goStatus: 503, reference: GO_NUMBER },
        expect.any(String),
      );
    });
  });

  describe('Go の番号は、形が合うときだけ使う（ADR-014 の2節）', () => {
    // JWT は英数字・-・_ を「.」でつないだもの。「.」を許すと、写されたトークンが画面とログに出る
    it.each([
      [401, 500, 'Internal Server Error'],
      [500, 500, 'Internal Server Error'],
    ])(
      '%i の instance に内部トークンが入っていても、応答とログに出さない',
      async (goStatus, status, title) => {
        let token = '';
        await goServes((req, res) => {
          token = String(req.headers['x-internal-token']);
          res
            .writeHead(goStatus, { 'content-type': PROBLEM })
            .end(JSON.stringify({ instance: `/errors/${token}` }));
        });

        await expectNextProblem(await relay(), status, title);

        expect(token.split('.')).toHaveLength(3);
        expect(loggedText()).not.toContain(token);
      },
    );
  });

  // 呼び出し側が例外を受け止めても、つながらなかった事実は変わらない
  it('呼び出し側が通信の例外を受け止めても、502 にしてログに残す', async () => {
    await goServes((req) => req.socket.destroy());

    const response = await relayToFishingApi(
      { userId: '0b8f3c1e-5a2d-4f7b-9c10-2d6e8a4b7f01', endpoint: '/api/weather' },
      (go) =>
        go.GET('/api/weather', { params: { query: { lat: 35, lon: 139 } } }).catch(() => undefined),
    );

    await expectNextProblem(response, 502, 'Bad Gateway');
  });
});
