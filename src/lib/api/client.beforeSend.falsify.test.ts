// 反証テスト（実装者とは別のモデルのエージェント Antigravity が提案。
// 仕様: docs/reference/api-error-handling.md「タイムアウトとリトライの設定」、docs/reference/observability.md「上流の所要時間」、
// src/lib/api/types.ts の beforeSend）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const loggerMock = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('../logger', () => ({ logger: loggerMock }));

import { setupTestMeter } from '../telemetry/testMeter';
import { ApiClient } from './client';
import { ApiError, ApiErrorType } from './types';

const readMetric = setupTestMeter();
const fetchMock = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// 回数の例外（testing-policy 5節）: 送らないときは枠を使わないこと、上流を呼ばないことが仕様
describe('反証: ApiClient の beforeSend', () => {
  it('API キーが未設定のときは beforeSend を呼ばず、送らず、計測にも記録しない', async () => {
    const beforeSend = vi.fn(async () => {});
    const client = new ApiClient('https://example.test/api', '', 'appid', true);

    await expect(client.get('/weather', { beforeSend })).rejects.toMatchObject({
      type: 'CLIENT_ERROR',
      retryable: false,
    });

    expect(beforeSend).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await readMetric('fishing.upstream.request.duration')).toEqual([]);
  });

  // どれも、送ったあとに起きれば自動リトライの対象になる失敗
  it.each([
    ['retryable の ApiError', new ApiError('temp', ApiErrorType.SERVER_ERROR, 503, true)],
    ['fetch を含む TypeError', new TypeError('fetch failed in hook')],
    ['AbortError', new DOMException('aborted in hook', 'AbortError')],
  ])(
    'beforeSend が %s を投げたら、そのまま投げ、送らず、リトライも記録もしない',
    async (_label, thrown) => {
      const beforeSend = vi.fn(async () => {
        throw thrown;
      });
      const client = new ApiClient('https://example.test/api', 'secret', 'appid', true);

      const settled = client.get('/weather', { beforeSend }).catch((error: unknown) => error);
      await vi.runAllTimersAsync();

      expect(await settled).toBe(thrown);
      expect(beforeSend).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await readMetric('fishing.upstream.request.duration')).toEqual([]);
    },
  );
});
