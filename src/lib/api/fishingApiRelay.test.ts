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
export const routeShape = (limit: typeof withUserRateLimit) =>
  limit('weather', (userId) =>
    relayToFishingApi({ userId, endpoint: '/api/weather' }, (go) =>
      go.GET('/api/weather', { params: { query: { lat: 35, lon: 139 } } }),
    ),
  );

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
