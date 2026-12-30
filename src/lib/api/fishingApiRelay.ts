/**
 * Go（Fishing-api）への中継の共通部分（#536）。仕様は docs/reference/api-error-handling.md#fishing-apigoへの中継。
 * 呼び出し側（weather と tide の Route Handler）は #537 で足す。
 */
import { STATUS_CODES } from 'node:http';
import { isSpanContextValid, trace } from '@opentelemetry/api';
import { NextResponse } from 'next/server';
import { logApiError } from '../apiErrorUtils';
import { logger } from '../logger';
import { createFishingApiClient } from './fishingApiClient';
import { createInternalToken } from './internalToken';
import { ApiError, ApiErrorType, FishingApiConfigError } from './types';

// Go の上限は全体で 10 秒（ADR-014 の5節）。同じ長さでは、Go が 10 秒で返す 504 と番号を受け取る前に
// 打ち切りうるので、往復と書き出しの余裕を 2 秒足す
const TIMEOUT_MS = 12_000;
// ADR-014 の2節の形。画面（apiRequest.ts）と同じ条件
const GO_INSTANCE = /^\/errors\/([A-Za-z0-9_-]{1,128})$/;

// OpenAPI に書いたステータス（内部トークンの誤りの 401 は除く。ADR 0009）と、利用者が直せる 4xx（ADR-014）
const PASS_THROUGH_STATUSES = new Set([200, 400, 404, 405, 409, 413, 422, 429, 500, 502, 503, 504]);
const PASS_THROUGH_HEADERS = ['content-type', 'cache-control', 'retry-after', 'allow'];

interface RelayOptions {
  /** `auth()` で確かめた user.id */
  userId: string;
  /** ログに載せる Next のルート */
  endpoint: string;
}

type FishingApiClient = ReturnType<typeof createFishingApiClient>;

interface GoResponse {
  status: number;
  headers: Headers;
  body: ArrayBuffer;
}

/** Go の本文の instance の番号。決まりの形でなければ使わない（応答にもログにも流さない） */
function goReference(body: ArrayBuffer): string | undefined {
  let instance: unknown;
  try {
    instance = JSON.parse(new TextDecoder().decode(body))?.instance;
  } catch {
    // JSON でない本文には番号が無い。呼び出し元が Next の番号にして、ログに残す
    return undefined;
  }
  return typeof instance === 'string' ? GO_INSTANCE.exec(instance)?.[1] : undefined;
}

/** Next の番号。トレースを送らない環境でも必ず作る（ADR-014 の2節） */
function nextReference(): string {
  const span = trace.getActiveSpan()?.spanContext();
  return span && isSpanContextValid(span) ? span.traceId : crypto.randomUUID().replaceAll('-', '');
}

/** Next が作る本文。内部の接続先・設定の名前・例外の文は入れない */
function problemResponse(status: number, reference: string, retryAfter?: string | null) {
  return NextResponse.json(
    {
      type: 'about:blank',
      title: STATUS_CODES[status],
      status,
      instance: `/errors/${reference}`,
    },
    {
      status,
      headers: {
        'content-type': 'application/problem+json',
        ...(retryAfter && { 'retry-after': retryAfter }),
      },
    },
  );
}

interface FailOptions {
  endpoint: string;
  status: 500 | 502 | 504;
  type: ApiErrorType;
  message: string;
  context?: Record<string, unknown>;
  reference?: string;
}

/** 失敗をログに残し、同じ番号の応答を作る。502 と 504 は、時間がたてば回復する（ADR-014 の1節） */
function fail({
  endpoint,
  status,
  type,
  message,
  context,
  reference = nextReference(),
}: FailOptions) {
  logApiError(new ApiError(message, type, status, status !== 500), {
    endpoint,
    reference,
    ...context,
  });
  return problemResponse(status, reference);
}

/** 5xx の本文を作り直す理由。決まりの形なら undefined */
function rebuildReason(isProblem: boolean, fromGo: string | undefined) {
  if (!isProblem) return 'not_problem_json';
  if (fromGo === undefined) return 'no_valid_instance';
  return undefined;
}

/** Go の応答を、そのまま通すか、本文を作り直すか、500 にするかを決める */
function relayResponse(endpoint: string, received: GoResponse): NextResponse {
  const { status, body } = received;
  if (!PASS_THROUGH_STATUSES.has(status)) {
    // 内部トークンの 401 と、決まりに無いステータスは、開発者の対応が要る 500（ADR-014 の4節）
    return fail({
      endpoint,
      status: 500,
      type: ApiErrorType.SERVER_ERROR,
      message: `Fishing-api returned ${status}`,
      context: { goStatus: status },
      reference: goReference(body),
    });
  }

  const mediaType = received.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  const isProblem = mediaType === 'application/problem+json';
  if (status >= 500) {
    const fromGo = goReference(body);
    // 決まりの形でなければ、本文を作り直す。Go の本文はログに書かず、理由だけを残す
    const rebuilt = rebuildReason(isProblem, fromGo);
    const reference = fromGo ?? nextReference();
    logger.error(
      { type: 'API_ERROR', endpoint, goStatus: status, reference, ...(rebuilt && { rebuilt }) },
      'Fishing-api returned an error',
    );
    if (rebuilt) return problemResponse(status, reference, received.headers.get('retry-after'));
  } else if ((status === 404 || status === 405) && !isProblem) {
    // Go が自分で返す 404・405 は problem+json（ADR-014）。違う形なら、パスの設定の誤りを疑う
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

export async function relayToFishingApi(
  { userId, endpoint }: RelayOptions,
  call: (go: FishingApiClient) => Promise<unknown>,
): Promise<NextResponse> {
  const controller = new AbortController();
  let received: GoResponse | undefined;
  // 通信の失敗だけを覚える。ほかの例外はコードの誤りなので、投げて 500 にする
  // 時間切れかは失敗の時点で決める。呼び出し側が受け止めて処理を続けると、あとから期限が過ぎうる
  let networkFailure: { error: unknown; timedOut: boolean } | undefined;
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
          networkFailure = { error, timedOut: controller.signal.aborted };
          throw error;
        }
        return new Response(null, { status: 204 });
      },
    });
  } catch (error) {
    if (!(error instanceof FishingApiConfigError)) throw error;
    // 鍵か接続先の設定の誤り。やり直しても直らない
    return fail({
      endpoint,
      status: 500,
      type: ApiErrorType.SERVER_ERROR,
      message: error.message,
    });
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
    const { error, timedOut } = networkFailure;
    // 原因はコード（ECONNREFUSED など）だけを残す。例外の全体には要求の中身が載りうる
    const causeCode = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
    const context = typeof causeCode === 'string' ? { causeCode } : undefined;
    if (timedOut) {
      return fail({
        endpoint,
        status: 504,
        type: ApiErrorType.TIMEOUT,
        message: `Request timeout after ${TIMEOUT_MS}ms`,
        context,
      });
    }
    return fail({
      endpoint,
      status: 502,
      type: ApiErrorType.NETWORK_ERROR,
      message: 'Network error',
      context,
    });
  }
  if (!received) {
    throw new Error('Fishing-api was not called');
  }

  return relayResponse(endpoint, received);
}
