/**
 * Go（Fishing-api）への中継の共通部分（#536）。仕様は docs/reference/fishing-api-relay.md。
 * 呼び出し側（weather と tide の Route Handler）は #537 で足す。
 */
import { NextResponse } from 'next/server';
import { createApiErrorResponse } from '../apiErrorUtils';
import { logger } from '../logger';
import { createApiError } from './errorHandler';
import { createFishingApiClient } from './fishingApiClient';
import { createInternalToken } from './internalToken';
import { ApiError, ApiErrorType } from './types';

const TIMEOUT_MS = 10_000;

// OpenAPI に書いたステータスから、内部トークンの誤り（401）を除いたもの（ADR 0009）
const PASS_THROUGH_STATUSES = new Set([200, 400, 500, 502, 503, 504]);
const PASS_THROUGH_HEADERS = ['content-type', 'cache-control'];

interface RelayOptions {
  /** `auth()` で確かめた user.id */
  userId: string;
  /** ログに載せる Next のルート */
  endpoint: string;
  /** Next が作るエラーの応答に足す項目（weather の `success: false` など） */
  errorFields?: Record<string, unknown>;
}

type FishingApiClient = ReturnType<typeof createFishingApiClient>;

interface GoResponse {
  status: number;
  headers: Headers;
  body: ArrayBuffer;
}

export async function relayToFishingApi(
  { userId, endpoint, errorFields }: RelayOptions,
  call: (go: FishingApiClient) => Promise<unknown>,
): Promise<Response> {
  const fail = (error: ApiError, context?: Record<string, unknown>) =>
    createApiErrorResponse(error, { endpoint, ...context }, errorFields);

  const controller = new AbortController();
  let received: GoResponse | undefined;
  let go: FishingApiClient;

  try {
    go = createFishingApiClient({
      headers: { 'X-Internal-Token': await createInternalToken(userId) },
      // 本文をそのまま返すので、openapi-fetch が解釈する前に受け取っておく
      fetch: async (request) => {
        // リダイレクトを追うと、内部トークンが別の接続先へ出る
        const response = await fetch(request, { signal: controller.signal, redirect: 'manual' });
        const body = await response.arrayBuffer();
        received = { status: response.status, headers: response.headers, body };
        return new Response(null, { status: 204 });
      },
    });
  } catch (error) {
    // 鍵か接続先の設定の誤り。やり直しても直らない
    return fail(
      new ApiError(
        error instanceof Error ? error.message : String(error),
        ApiErrorType.SERVER_ERROR,
        502,
        false,
      ),
    );
  }

  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    await call(go);
    if (!received) {
      throw new Error('Fishing-api was not called');
    }
  } catch (error) {
    const timedOut = controller.signal.aborted;
    return fail(
      new ApiError(
        timedOut
          ? `Request timeout after ${TIMEOUT_MS}ms`
          : `Network error: ${error instanceof Error ? error.message : String(error)}`,
        timedOut ? ApiErrorType.TIMEOUT : ApiErrorType.NETWORK_ERROR,
        undefined,
        true,
      ),
    );
  } finally {
    clearTimeout(timeoutId);
  }

  const { status, body } = received;
  if (!PASS_THROUGH_STATUSES.has(status)) {
    return fail(createApiError(502, `Fishing-api returned ${status}`), { goStatus: status });
  }
  if (status >= 500) {
    logger.error({ endpoint, goStatus: status }, 'Fishing-api returned an error');
  }

  const headers = new Headers();
  for (const name of PASS_THROUGH_HEADERS) {
    const value = received.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new NextResponse(body, { status, headers });
}
