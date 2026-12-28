/**
 * Go（Fishing-api）への中継の共通部分（#536）。仕様は docs/reference/api-error-handling.md#fishing-apigoへの中継。
 * 呼び出し側（weather と tide の Route Handler）は #537 で足す。
 */
import { NextResponse } from 'next/server';
import { createApiErrorResponse } from '../apiErrorUtils';
import { logger } from '../logger';
import { createFishingApiClient } from './fishingApiClient';
import { createInternalToken } from './internalToken';
import { ApiError, ApiErrorType, FishingApiConfigError } from './types';

const TIMEOUT_MS = 10_000;

// OpenAPI に書いたステータス（内部トークンの誤りの 401 は除く。ADR 0009）と、利用者が直せる 4xx（ADR-014）
const PASS_THROUGH_STATUSES = new Set([200, 400, 404, 405, 409, 413, 422, 429, 500, 502, 503, 504]);
const PASS_THROUGH_HEADERS = ['content-type', 'cache-control', 'retry-after', 'allow'];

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
): Promise<NextResponse> {
  const fail = (error: ApiError, context?: Record<string, unknown>) =>
    createApiErrorResponse(error, { endpoint, ...context }, errorFields);

  const controller = new AbortController();
  let received: GoResponse | undefined;
  // 通信の失敗だけを覚える。ほかの例外はコードの誤りなので、投げて 500 にする
  let networkFailure: { error: unknown } | undefined;
  let go: FishingApiClient;

  try {
    go = createFishingApiClient({
      headers: { 'X-Internal-Token': await createInternalToken(userId) },
      // 本文をそのまま返すので、openapi-fetch が解釈する前に受け取っておく
      fetch: async (request) => {
        // リダイレクトを追うと、内部トークンが別の接続先へ出る
        try {
          const response = await fetch(request, { signal: controller.signal, redirect: 'manual' });
          const body = await response.arrayBuffer();
          received = { status: response.status, headers: response.headers, body };
        } catch (error) {
          networkFailure = { error };
          throw error;
        }
        return new Response(null, { status: 204 });
      },
    });
  } catch (error) {
    if (!(error instanceof FishingApiConfigError)) throw error;
    // 鍵か接続先の設定の誤り。やり直しても直らない
    return fail(new ApiError(error.message, ApiErrorType.SERVER_ERROR, 502, false));
  }

  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    await call(go);
  } catch (error) {
    if (!networkFailure) throw error;
  } finally {
    clearTimeout(timeoutId);
  }

  if (networkFailure) {
    const { error } = networkFailure;
    const timedOut = controller.signal.aborted;
    // 原因はコード（ECONNREFUSED など）だけを残す。例外の全体には要求の中身が載りうる
    const causeCode = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
    return fail(
      new ApiError(
        timedOut
          ? `Request timeout after ${TIMEOUT_MS}ms`
          : `Network error: ${error instanceof Error ? error.message : String(error)}`,
        timedOut ? ApiErrorType.TIMEOUT : ApiErrorType.NETWORK_ERROR,
        undefined,
        true,
      ),
      { ...(typeof causeCode === 'string' && { causeCode }) },
    );
  }
  if (!received) {
    throw new Error('Fishing-api was not called');
  }

  const { status, body } = received;
  if (!PASS_THROUGH_STATUSES.has(status)) {
    // 鍵の不一致（401）や経路の食い違いは、再試行しても直らない
    const error = new ApiError(
      `Fishing-api returned ${status}`,
      ApiErrorType.SERVER_ERROR,
      502,
      false,
    );
    return fail(error, { goStatus: status });
  }
  // Go が自分で返す 404・405 は problem+json（ADR-014）。違う形なら、パスの設定の誤りを疑う
  const mediaType = received.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  const unexpectedNotFound =
    (status === 404 || status === 405) && mediaType !== 'application/problem+json';
  if (status >= 500 || unexpectedNotFound) {
    logger.error(
      { type: 'API_ERROR', endpoint, goStatus: status },
      'Fishing-api returned an error',
    );
  }

  const headers = new Headers();
  for (const name of PASS_THROUGH_HEADERS) {
    const value = received.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new NextResponse(body, { status, headers });
}
