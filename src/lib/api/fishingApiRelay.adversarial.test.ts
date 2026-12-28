/**
 * 中継の反証テスト（#536、実装者とは別のエージェントが作成）。
 * 期待値の出どころ: issue #536、Fishing-api の ADR 0009「内部トークン」「中継の失敗と戻し方」、
 * docs/reference/api-error-handling.md#fishing-apigoへの中継。
 * Next が作る 502（401 など）の retryable はオーナー判断待ちなので、ここでは固定しない。
 */
import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/lib/logger';
import { relayToFishingApi } from './fishingApiRelay';

vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const USER_A = '0b8f3c1e-5a2d-4f7b-9c10-2d6e8a4b7f01';
const USER_B = '7c2a9d40-1e6b-4a35-8f92-b5c0d3e1a642';
const SECRET = 'test-only-internal-token-secret-0123456789';

const servers: Server[] = [];

beforeEach(() => {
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

const relay = (userId = USER_A, errorFields?: Record<string, unknown>) =>
  relayToFishingApi({ userId, endpoint: '/api/weather', errorFields }, (go) =>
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

      expect(response.status).toBe(502);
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
    '%i の本文の途中で接続が切れたら、欠けた本文を返さず 502 NETWORK_ERROR',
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
      expect(JSON.parse(body)).toMatchObject({ code: 'NETWORK_ERROR' });
      expect(body).not.toContain('partial-marker');
    },
  );

  it('閉じたポートは 502 NETWORK_ERROR で、原因のコードを残す', async () => {
    const go = await listen(() => {});
    const server = servers.pop() as Server;
    await new Promise((resolve) => server.close(resolve));
    vi.stubEnv('FISHING_API_BASE_URL', go);

    const response = await relay();

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'NETWORK_ERROR' });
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

describe('期限は要求ごとに、本文まで含めて 10 秒', () => {
  // 中止の合図は init から直接取る。new Request() の signal は、GC が走ると合図を受け取れないことがある
  const stalledBody = (signal: AbortSignal) =>
    new ReadableStream({
      start: (c) => signal.addEventListener('abort', () => c.error(signal.reason)),
    });

  it('ヘッダーが 6 秒で届いても、期限は延びず、開始から 10 秒で 504', async () => {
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
    await vi.advanceTimersByTimeAsync(10_000);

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

    await vi.advanceTimersByTimeAsync(5_000);
    expect(status).toEqual({ first: 504 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(status).toEqual({ first: 504, second: 504 });
    await Promise.all([first, second]);
  });
});

describe('画面へ返すもの', () => {
  // ADR-014: 200・400・500・502・503・504 と 404・405・409・413・422・429 のほかは通さない
  it.each([204, 206, 304, 401, 402, 403, 418, 499, 505, 599])(
    'ほかのステータス %i は、本文もヘッダーも引き継がず 502',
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

      expect(response.status).toBe(502);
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
      expect(JSON.parse(body)).toMatchObject({ code: 'SERVER_ERROR' });
      expect(body).not.toContain('go-body-marker');
    },
  );

  it.each([200, 422, 503])(
    '%i のまま返すときも、決めていないヘッダーは通さず、本文に項目を足さない',
    async (status) => {
      let token = '';
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        token = tokenOf(input, init);
        return new Response('{"a":1}', {
          status,
          headers: {
            'content-type': 'application/json',
            'set-cookie': 'session=go',
            location: 'http://elsewhere.test/',
            'x-internal-token': token,
            'access-control-allow-origin': '*',
          },
        });
      });

      const response = await relay(USER_A, { success: false });

      expect([...response.headers.keys()]).toEqual(['content-type']);
      expect(await response.text()).toBe('{"a":1}');
    },
  );

  // ADR-014 で Go の 5xx も problem+json になる。404・405 と違い、形によらずエラーログを残す
  it.each([500, 502, 503, 504])('%i は、problem+json でもエラーログを残す', async (status) => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response('{}', { status, headers: { 'content-type': 'application/problem+json' } }),
    );

    expect((await relay()).status).toBe(status);

    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [{ type: 'API_ERROR', endpoint: '/api/weather', goStatus: status }, expect.any(String)],
    ]);
  });

  // weather の応答の形（success: false）は、どの失敗でも保つ
  it.each([
    ['設定の誤り', 502, () => vi.stubEnv('INTERNAL_TOKEN_SECRET', '')],
    [
      '接続の失敗',
      502,
      () => vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed'))),
    ],
  ])('%s でも、呼び出し元の追加の項目が入る', async (_name, status, arrange) => {
    arrange();

    const response = await relay(USER_A, { success: false });

    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ success: false });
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
