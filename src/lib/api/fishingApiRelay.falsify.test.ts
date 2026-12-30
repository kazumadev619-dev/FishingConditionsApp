/**
 * 中継の失敗の応答の反証テスト（ADR-014、実装者とは別のエージェントが作成）。
 * 期待値の出どころ: ADR-014 の2・4・5節、docs/reference/api-error-handling.md#fishing-apigoへの中継。
 * fetch を差し替えると作れない失敗（範囲外のステータス、壊れた HTTP、途中の切断）を、実際の通信で確かめる。
 */
import { createServer, type RequestListener } from 'node:http';
import {
  type AddressInfo,
  createServer as createTcpServer,
  type Server,
  type Socket,
} from 'node:net';
import { gzipSync } from 'node:zlib';
import { trace } from '@opentelemetry/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/lib/logger';
import { relayToFishingApi } from './fishingApiRelay';

vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const GO_NUMBER = '0af7651916cd43dd8448eb211c80319c';
const PROBLEM = 'application/problem+json';

const servers: Server[] = [];
const sockets = new Set<Socket>();

beforeEach(() => {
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

async function listen(server: Server) {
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
