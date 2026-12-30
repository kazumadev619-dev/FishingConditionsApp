import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/lib/logger';
import { requestApi } from './apiRequest';

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

// 期待値は issue #583「39-4〜39-6」「39-1b〜39-3」(2026-12-28) と ADR-014 の3節から決める。
// 守る状態: 例外を投げない／成功・失敗・取り消しを型で見分けられる／
// 応答の文・例外の文・detail・title を返さない／番号は出すと決まった失敗の /errors/{trace_id} だけ。
// 偽物にするのは fetch と logger だけ（logger はログの内容を見るため）。
const OTHER_4XX = '受け付けられませんでした。内容を確かめて、もう一度お試しください。';
const LIMIT = 'お気に入りに登録できる件数の上限に達しています。';
const ALREADY = '既にお気に入りに追加されています。';
const TEMPORARY = '一時的に利用できません。時間をおいて、もう一度お試しください。';
const SERVER = 'サーバーで問題が発生しました。';
const NETWORK = '通信できませんでした。接続を確かめて、もう一度お試しください。';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(logger.error).mockClear();
});

function stubFetch(impl: (url: string, init?: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal('fetch', fn);
  return fn;
}
const respond = (response: Response) => stubFetch(async () => response);

const problem = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/problem+json', ...headers },
  });
const legacy = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers });

async function failureOf(response: Response) {
  respond(response);
  const result = await requestApi('/api/x');
  if (result.kind !== 'failure') throw new Error(`failure ではない: ${result.kind}`);
  return result.failure;
}

describe('requestApi: 成功', () => {
  it('本文の中身を返す', async () => {
    respond(Response.json({ score: 80 }));
    expect(await requestApi('/api/scores')).toEqual({ kind: 'success', data: { score: 80 } });
  });

  it.each([
    ['204', () => new Response(null, { status: 204 })],
    ['本文が空の 200', () => new Response('', { status: 200 })],
  ])('本文の無い成功（%s）は成功として返す', async (_name, make) => {
    respond(make());
    expect(await requestApi('/api/x')).toEqual({ kind: 'success', data: undefined });
  });

  it('呼び出し側が渡した url と init をそのまま fetch に渡す', async () => {
    const fetchFn = respond(Response.json({}));
    const init = {
      method: 'POST',
      body: '{"a":1}',
      headers: { 'content-type': 'application/json' },
    };
    await requestApi('/api/favorites', init);
    expect(fetchFn).toHaveBeenCalledWith('/api/favorites', init);
  });

  it.each([
    ['JSON として読めない本文', new Response('<html>ok</html>', { status: 200 })],
    ['途中で切れた JSON', new Response('{"a":', { status: 200 })],
  ])('成功のステータスで %s のときは、500 と同じ扱いの失敗にする', async (_name, response) => {
    expect(await failureOf(response)).toEqual({
      message: SERVER,
      canRetry: false,
      errors: [],
    });
  });
});

describe('requestApi: problem+json の失敗', () => {
  it('type・文・再試行を返す。4xx に番号は出さない', async () => {
    const failure = await failureOf(
      problem(422, {
        type: '/problems/favorites-limit',
        status: 422,
        instance: '/errors/abc123',
      }),
    );
    expect(failure).toEqual({
      message: LIMIT,
      canRetry: false,
      type: '/problems/favorites-limit',
      errors: [],
    });
  });

  it('502・503・504 は番号と再試行を返す', async () => {
    const failure = await failureOf(
      problem(503, { type: 'about:blank', instance: '/errors/0af7651916cd43dd8448eb211c80319c' }),
    );
    expect(failure).toEqual({
      message: TEMPORARY,
      canRetry: true,
      type: 'about:blank',
      reference: '0af7651916cd43dd8448eb211c80319c',
      errors: [],
    });
  });

  it('500 は番号を返し、再試行は出さない', async () => {
    const failure = await failureOf(problem(500, { type: 'about:blank', instance: '/errors/t-1' }));
    expect(failure).toMatchObject({ message: SERVER, canRetry: false, reference: 't-1' });
  });

  it.each([
    ['instance が無い', {}],
    ['instance が文字列でない', { instance: 12 }],
    ['/errors/ で始まらない', { instance: '/other/abc' }],
    ['trace_id が空', { instance: '/errors/' }],
    ['URL の形', { instance: 'https://example.com/errors/abc' }],
    ['trace_id の後ろに続きがある', { instance: '/errors/abc/def' }],
    ['空白や記号が混ざる', { instance: '/errors/<b>x</b>' }],
  ])('instance が %s ときは、番号なし', async (_name, extra) => {
    const failure = await failureOf(problem(500, { type: 'about:blank', ...extra }));
    expect(failure.reference).toBeUndefined();
    expect(failure.message).toBe(SERVER);
  });

  it('errors は項目の名前（parameter）だけを返し、detail・title・応答の文は返さない', async () => {
    const failure = await failureOf(
      problem(422, {
        type: '/problems/validation',
        title: 'TITLE-SECRET',
        detail: 'DETAIL-SECRET',
        errors: [
          { parameter: 'lat', detail: 'ERR-DETAIL-1', title: 'ERR-TITLE-1' },
          { parameter: 'lng', detail: 'ERR-DETAIL-2' },
        ],
      }),
    );
    expect(failure).toEqual({
      message: OTHER_4XX,
      canRetry: false,
      type: '/problems/validation',
      errors: [{ parameter: 'lat' }, { parameter: 'lng' }],
    });
    expect(JSON.stringify(failure)).not.toMatch(/SECRET|ERR-/);
  });

  it.each([
    ['配列でない', 'lat'],
    ['null', null],
    ['オブジェクト', { parameter: 'lat' }],
  ])('errors が %s ときは空にする', async (_name, errors) => {
    const failure = await failureOf(problem(422, { type: '/problems/validation', errors }));
    expect(failure.errors).toEqual([]);
  });

  it('errors の中の想定外の要素は捨てる', async () => {
    const failure = await failureOf(
      problem(422, {
        type: '/problems/validation',
        errors: [null, 'lat', 3, [], {}, { parameter: 5 }, { parameter: '' }, { parameter: 'ok' }],
      }),
    );
    expect(failure.errors).toEqual([{ parameter: 'ok' }]);
  });

  it('type が空文字のときは、type が無いのと同じにする', async () => {
    const failure = await failureOf(problem(500, { type: '' }));
    expect(failure).toEqual({ message: SERVER, canRetry: false, errors: [] });
  });

  it('about:blank の 422・409 は読み替えず、ステータスで選ぶ', async () => {
    expect(await failureOf(problem(422, { type: 'about:blank' }))).toMatchObject({
      message: OTHER_4XX,
    });
    expect(await failureOf(problem(409, { type: 'about:blank' }))).toMatchObject({
      message: OTHER_4XX,
    });
    expect(await failureOf(problem(409, {}))).toMatchObject({ message: OTHER_4XX });
  });

  it('429 は Retry-After の秒数を文に入れる', async () => {
    const failure = await failureOf(problem(429, { type: 'about:blank' }, { 'retry-after': '30' }));
    expect(failure.message).toBe('回数が多すぎます。30秒後にもう一度お試しください。');
  });
});

describe('requestApi: 今の Next の形（Go に置き換えたら消す）', () => {
  it.each([
    [
      '{error, code, status} の 400',
      400,
      { error: 'x', code: 'BAD', status: 400 },
      '送信した内容を読み取れませんでした。ページを読み込み直してください。',
    ],
    ['{error} の 401', 401, { error: 'Invalid session' }, 'ログインが必要です。'],
    ['{error} の 404', 404, { error: 'Not found' }, '見つかりませんでした。'],
  ])('%s はステータスで文を選ぶ', async (_name, status, body, message) => {
    expect(await failureOf(legacy(status, body))).toEqual({
      message,
      canRetry: false,
      errors: [],
      ...(status === 404 && { notFound: true }),
    });
  });

  it('{error, code, retryable} の 500 は番号なしの 500 の文にする', async () => {
    expect(
      await failureOf(legacy(500, { error: 'x', code: 'INTERNAL_ERROR', retryable: true })),
    ).toEqual({ message: SERVER, canRetry: false, errors: [] });
  });

  it('{error} の 422 は、お気に入りの件数の上限として読む', async () => {
    expect(await failureOf(legacy(422, { error: 'Favorites limit reached' }))).toEqual({
      message: LIMIT,
      canRetry: false,
      type: '/problems/favorites-limit',
      errors: [],
    });
  });

  it('{error, locationId} の 409 は、登録済みとして読む', async () => {
    expect(
      await failureOf(legacy(409, { error: 'Already added to favorites', locationId: 'loc-1' })),
    ).toEqual({
      message: ALREADY,
      canRetry: false,
      type: '/problems/already-favorited',
      locationId: 'loc-1',
      errors: [],
    });
  });

  it('type が文字列として付いている application/json は読み替えない', async () => {
    expect(await failureOf(legacy(422, { type: 'about:blank' }))).toMatchObject({
      message: OTHER_4XX,
    });
  });

  it('本文が読めない application/json の 422 も、件数の上限として読む', async () => {
    const failure = await failureOf(
      new Response('not json', { status: 422, headers: { 'content-type': 'application/json' } }),
    );
    expect(failure.message).toBe(LIMIT);
  });

  it('読み替えは 422・409 だけ。405 は変えない', async () => {
    expect(await failureOf(legacy(405, { error: 'x' }))).toMatchObject({ message: OTHER_4XX });
  });
});

describe('requestApi: 読めない本文・想定外の型', () => {
  it('HTML の 502 は、ステータスで文を選ぶ（番号なし）', async () => {
    const failure = await failureOf(
      new Response('<html>Bad Gateway</html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      }),
    );
    expect(failure).toEqual({ message: TEMPORARY, canRetry: true, errors: [] });
  });

  // 自分たちの API の 404 とは見分ける（notFound を付けない。#583）
  it.each([
    ['content-type が無い 404', undefined],
    ['HTML の 404', 'text/html'],
    ['application/json と名乗って壊れた 404', 'application/json'],
  ])('%s も、ステータスで選ぶ', async (_name, type) => {
    const headers = type ? { 'content-type': type } : undefined;
    expect(await failureOf(new Response('nope', { status: 404, headers }))).toEqual({
      message: '見つかりませんでした。',
      canRetry: false,
      errors: [],
    });
  });

  it('problem+json と名乗って壊れた本文は、ステータスで選ぶ', async () => {
    const failure = await failureOf(
      new Response('{"type":', {
        status: 503,
        headers: { 'content-type': 'application/problem+json' },
      }),
    );
    expect(failure).toMatchObject({ message: TEMPORARY, canRetry: true });
  });

  it.each([
    ['null', null, undefined],
    ['配列', [], undefined],
    ['文字列', 'x', undefined],
    ['数', 1, undefined],
    ['type が数', { type: 1, errors: 'x', instance: ['/errors/a'] }, undefined],
    ['type が constructor', { type: 'constructor' }, 'constructor'],
    ['type が __proto__', { type: '__proto__' }, '__proto__'],
    ['type が配列', { type: ['/problems/favorites-limit'] }, undefined],
  ])('本文が %s でも壊れず、ステータスで選ぶ', async (_name, body, type) => {
    expect(await failureOf(problem(500, body))).toEqual({
      message: SERVER,
      canRetry: false,
      errors: [],
      ...(type !== undefined && { type }),
    });
  });

  it('JSON と名乗らない応答の本文は、JSON の形でも読まない', async () => {
    const failure = await failureOf(
      new Response('{"type":"/problems/favorites-limit","instance":"/errors/abc"}', {
        status: 502,
        headers: { 'content-type': 'text/plain' },
      }),
    );
    expect(failure).toEqual({ message: TEMPORARY, canRetry: true, errors: [] });
  });
});

describe('requestApi: 登録済みの locationId', () => {
  const ALREADY_TYPE = '/problems/already-favorited';

  it('problem+json の 409 は、本文の locationId を返す', async () => {
    expect(await failureOf(problem(409, { type: ALREADY_TYPE, locationId: 'loc-2' }))).toEqual({
      message: ALREADY,
      canRetry: false,
      type: ALREADY_TYPE,
      locationId: 'loc-2',
      errors: [],
    });
  });

  it.each([
    ['文字列でない', { locationId: 5 }],
    ['null', { locationId: null }],
    ['配列', { locationId: ['loc'] }],
    ['空文字', { locationId: '' }],
    ['無い', {}],
  ])('locationId が %s ときは、項目を入れない', async (_name, extra) => {
    const a = await failureOf(problem(409, { type: ALREADY_TYPE, ...extra }));
    const b = await failureOf(legacy(409, { error: 'x', ...extra }));
    for (const failure of [a, b]) {
      expect(failure).toEqual({
        message: ALREADY,
        canRetry: false,
        type: ALREADY_TYPE,
        errors: [],
      });
      expect('locationId' in failure).toBe(false);
    }
  });

  it('type で決める。ステータスが 409 でなくても、この type なら返す', async () => {
    expect(
      (await failureOf(problem(400, { type: ALREADY_TYPE, locationId: 'loc-3' }))).locationId,
    ).toBe('loc-3');
  });

  it.each([
    ['favorites-limit', 422, { type: '/problems/favorites-limit' }],
    ['validation', 422, { type: '/problems/validation' }],
    ['about:blank の 409', 409, { type: 'about:blank' }],
    ['type が無い problem+json の 409', 409, {}],
    ['古い形の 422', 422, {}],
  ])('%s に locationId があっても返さない', async (_name, status, extra) => {
    const failure = await failureOf(
      status === 422 && Object.keys(extra).length === 0
        ? legacy(status, { error: 'x', locationId: 'loc-4' })
        : problem(status, { ...extra, locationId: 'loc-4' }),
    );
    expect('locationId' in failure).toBe(false);
  });
});

describe('requestApi: content-type・Retry-After・番号の境界', () => {
  it.each([
    ['problem+json に charset', 'application/problem+json; charset=utf-8'],
    ['大文字', 'Application/Problem+JSON'],
  ])('content-type が %s でも problem+json として読む', async (_name, contentType) => {
    const failure = await failureOf(
      new Response(
        JSON.stringify({ type: '/problems/favorites-limit', errors: [{ parameter: 'a' }] }),
        {
          status: 422,
          headers: { 'content-type': contentType },
        },
      ),
    );
    expect(failure).toEqual({
      message: LIMIT,
      canRetry: false,
      type: '/problems/favorites-limit',
      errors: [{ parameter: 'a' }],
    });
  });

  it('content-type の ; の前に空白があっても読む', async () => {
    const failure = await failureOf(
      new Response(JSON.stringify({ type: '/problems/favorites-limit' }), {
        status: 422,
        headers: { 'content-type': 'application/problem+json ; charset=utf-8' },
      }),
    );
    expect(failure.message).toBe(LIMIT);
  });

  it.each([['application/json; charset=utf-8'], ['APPLICATION/JSON']])(
    'content-type が %s の古い形の 409 も読み替える',
    async (contentType) => {
      const failure = await failureOf(
        new Response('{"error":"x"}', { status: 409, headers: { 'content-type': contentType } }),
      );
      expect(failure.message).toBe(ALREADY);
    },
  );

  it('JSON でない 429 でも Retry-After の秒数を文に入れる', async () => {
    const failure = await failureOf(
      new Response('<html>Too Many</html>', {
        status: 429,
        headers: { 'content-type': 'text/html', 'retry-after': '45' },
      }),
    );
    expect(failure.message).toBe('回数が多すぎます。45秒後にもう一度お試しください。');
  });

  it('JSON でない 503 は Retry-After があっても、一時的に利用できない文と再試行を返す', async () => {
    const failure = await failureOf(
      new Response('x', {
        status: 503,
        headers: { 'content-type': 'text/html', 'retry-after': '5' },
      }),
    );
    expect(failure).toEqual({ message: TEMPORARY, canRetry: true, errors: [] });
  });

  it('trace_id は 128 文字まで番号にし、129 文字は番号なしにする', async () => {
    const ok = 'a'.repeat(128);
    expect((await failureOf(problem(500, { instance: `/errors/${ok}` }))).reference).toBe(ok);
    expect(
      (await failureOf(problem(500, { instance: `/errors/${ok}a` }))).reference,
    ).toBeUndefined();
  });
});

describe('requestApi: 古い形で type が空文字', () => {
  it.each([
    [422, LIMIT, '/problems/favorites-limit'],
    [409, ALREADY, '/problems/already-favorited'],
  ])('application/json の %i は、type が空文字でも読み替える', async (status, message, type) => {
    expect(await failureOf(legacy(status, { type: '', error: 'x' }))).toEqual({
      message,
      canRetry: false,
      type,
      errors: [],
    });
  });
});

describe('requestApi: ログ', () => {
  const loggedCall = () => vi.mocked(logger.error).mock.calls[0]?.[0];
  const throwing = (error: unknown) =>
    stubFetch(async () => {
      throw error;
    });

  it('Error 以外が投げられても、例外を投げず通信の失敗として返し、? 以降を伏せて残す', async () => {
    throwing('boom at /api/x?q=SECRET');
    const result = await requestApi('/api/x');
    expect(result).toMatchObject({ kind: 'failure', failure: { message: NETWORK } });
    expect(loggedCall()).toEqual({
      thrown: { name: 'Error', message: 'boom at /api/x?…' },
      url: '/api/x',
      method: 'GET',
    });
  });

  it('cause は名前と message を残し、cause の message の ? 以降も伏せる', async () => {
    throwing(
      new TypeError('fetch failed', {
        cause: new Error('connect /api/x?lat=35&q=SECRET'),
      }),
    );
    await requestApi('/api/x');
    expect(loggedCall()).toEqual({
      thrown: {
        name: 'TypeError',
        message: 'fetch failed',
        cause: { name: 'Error', message: 'connect /api/x?…' },
      },
      url: '/api/x',
      method: 'GET',
    });
  });

  it('cause が Error でないときは、cause を入れない', async () => {
    throwing(new TypeError('fetch failed', { cause: 'plain?q=SECRET' }));
    await requestApi('/api/x');
    expect(loggedCall()).toEqual({
      thrown: { name: 'TypeError', message: 'fetch failed' },
      url: '/api/x',
      method: 'GET',
    });
  });

  it('1つの message に ? が2か所あっても、どちらも伏せる', async () => {
    throwing(new TypeError('from /api/x?q=SECRET1 to /api/y?q=SECRET2'));
    await requestApi('/api/x');
    expect(loggedCall()).toMatchObject({
      thrown: { message: 'from /api/x?… to /api/y?…' },
    });
  });

  it('url の # 以降はログに残さない', async () => {
    throwing(new TypeError('x'));
    await requestApi('/api/x#SECRET');
    expect(loggedCall()).toMatchObject({ url: '/api/x' });
  });

  it('method は、指定が無ければ GET、あれば指定の値を残す', async () => {
    throwing(new TypeError('x'));
    await requestApi('/api/x', { method: 'DELETE' });
    expect(loggedCall()).toMatchObject({ method: 'DELETE' });
  });

  it('成功のステータスで JSON でないときは、status・contentType・bodyLength を残す', async () => {
    respond(
      new Response('<html>BODYSECRET</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    await requestApi('/api/x?q=SECRETWORD');
    expect(loggedCall()).toEqual({
      parseError: { name: 'SyntaxError' },
      url: '/api/x',
      status: 200,
      contentType: 'text/html',
      bodyLength: '<html>BODYSECRET</html>'.length,
    });
  });

  it('通信の失敗は、ログを1件だけ残す。問い合わせ・本文・ヘッダーの値は残さない', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to parse URL from /api/scores?lat=35.1&q=SECRETWORD');
    });
    await requestApi('/api/scores?lat=35.1&q=SECRETWORD', {
      method: 'POST',
      body: 'BODYVALUE',
      headers: { authorization: 'HEADERVALUE' },
    });
    expect(logger.error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls[0]);
    expect(logged).toContain('Failed to parse URL');
    expect(logged).toContain('/api/scores');
    expect(logged).not.toMatch(/lat=|SECRETWORD|BODYVALUE|HEADERVALUE/);
  });

  it('取り消しではログを残さない', async () => {
    const controller = new AbortController();
    controller.abort();
    stubFetch(async (_url, init) => {
      throw init?.signal?.reason;
    });
    await requestApi('/api/x', { signal: controller.signal });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('成功のステータスで JSON として読めないときは、原因をログに残す。本文そのものは残さない', async () => {
    respond(new Response('<html>BODYSECRET</html>', { status: 200 }));
    await requestApi('/api/x?q=SECRETWORD');
    expect(logger.error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(vi.mocked(logger.error).mock.calls[0]);
    expect(logged).toContain('SyntaxError');
    expect(logged).not.toMatch(/BODYSECRET|SECRETWORD/);
  });

  it('正常な応答と失敗のステータスでは、ログを残さない', async () => {
    respond(Response.json({}));
    await requestApi('/api/x');
    respond(problem(500, { type: 'about:blank' }));
    await requestApi('/api/x');
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe('requestApi: 通信が切れた', () => {
  it('fetch が失敗したら、応答が無い失敗にする。例外の文は返さない', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    const result = await requestApi('/api/x');
    expect(result).toEqual({
      kind: 'failure',
      failure: { message: NETWORK, canRetry: true, errors: [] },
    });
    expect(JSON.stringify(result)).not.toContain('Failed to fetch');
  });

  function brokenBody(status: number) {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"a":'));
        controller.error(new TypeError('terminated'));
      },
    });
    return new Response(body, { status, headers: { 'content-type': 'application/json' } });
  }

  it.each([200, 502])('応答の途中で切れたとき（%i）も、同じ失敗にする', async (status) => {
    respond(brokenBody(status));
    expect(await requestApi('/api/x')).toEqual({
      kind: 'failure',
      failure: { message: NETWORK, canRetry: true, errors: [] },
    });
  });

  it('時間切れ（TimeoutError）は取り消しではなく、通信の失敗にする', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('timed out', 'TimeoutError'));
    stubFetch(async (_url, init) => {
      throw init?.signal?.reason;
    });
    const result = await requestApi('/api/x', { signal: controller.signal });
    expect(result).toMatchObject({
      kind: 'failure',
      failure: { message: NETWORK, canRetry: true },
    });
  });

  it('signal が取り消されていない AbortError は、通信の失敗にする', async () => {
    stubFetch(async () => {
      throw new DOMException('aborted', 'AbortError');
    });
    const result = await requestApi('/api/x', { signal: new AbortController().signal });
    expect(result.kind).toBe('failure');
  });
});

describe('requestApi: 取り消し', () => {
  const abortable = (signal: AbortSignal | null | undefined) =>
    new Promise<never>((_resolve, reject) => {
      const fail = () => reject(signal?.reason);
      if (signal?.aborted) fail();
      else signal?.addEventListener('abort', fail);
    });

  it('要求の前に取り消されていたら、取り消しを返す', async () => {
    stubFetch(async (_url, init) => abortable(init?.signal));
    const controller = new AbortController();
    controller.abort();
    expect(await requestApi('/api/x', { signal: controller.signal })).toEqual({ kind: 'aborted' });
  });

  it('応答を待っている間に取り消されたら、取り消しを返す', async () => {
    stubFetch(async (_url, init) => abortable(init?.signal));
    const controller = new AbortController();
    const pending = requestApi('/api/x', { signal: controller.signal });
    controller.abort(new Error('画面を離れた'));
    expect(await pending).toEqual({ kind: 'aborted' });
  });

  it.each([200, 500])(
    '本文を読んでいる途中で取り消されたら、取り消しを返す（%i）',
    async (status) => {
      const controller = new AbortController();
      stubFetch(async (_url, init) => {
        const body = new ReadableStream({
          start(stream) {
            stream.enqueue(new TextEncoder().encode('{"a":'));
            init?.signal?.addEventListener('abort', () => stream.error(init.signal?.reason));
          },
        });
        return new Response(body, { status, headers: { 'content-type': 'application/json' } });
      });
      const pending = requestApi('/api/x', { signal: controller.signal });
      await new Promise((resolve) => setTimeout(resolve, 0));
      controller.abort();
      expect(await pending).toEqual({ kind: 'aborted' });
    },
  );
});
