// 画面（ブラウザ）から自分たちの API を呼び、応答を読む共通関数。issue #583「39-4」、ADR-014 の3節による。
// 例外を投げず、成功・失敗・取り消しを kind で見分けられる値を返す。
// 応答の文・例外の文・detail・title は画面に出さない決まりなので、返さない。
import { logger } from '@/lib/logger';
import { getFailureMessage } from '@/lib/utils/failureMessage';

export type ApiFailure = {
  message: string;
  canRetry: boolean;
  /** problem+json の `type`（今の Next の形で読み替えたものを含む） */
  type?: string;
  /** お問い合わせ番号。出すと決まった失敗で、instance が /errors/{trace_id} の形のときだけ入る */
  reference?: string;
  /** 登録済みの場所の ID。type が /problems/already-favorited で、本文の locationId が空でない文字列のときだけ入る */
  locationId?: string;
  /** 項目の名前だけ。文は入れない */
  errors: { parameter: string }[];
};

export type ApiResult<T> =
  | { kind: 'success'; data: T }
  | { kind: 'failure'; failure: ApiFailure }
  | { kind: 'aborted' };

const ALREADY_FAVORITED = '/problems/already-favorited';
const TRACE_INSTANCE = /^\/errors\/([A-Za-z0-9_-]{1,128})$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// 呼び出し側が signal で取り消したか。時間切れ（TimeoutError）は取り消しではなく通信の失敗として扱う
function isCallerAbort(signal: AbortSignal | null | undefined): boolean {
  if (!signal?.aborted) return false;
  const reason: unknown = signal.reason;
  return !(reason instanceof DOMException && reason.name === 'TimeoutError');
}

function failure(
  status: number | null,
  parts: {
    type?: string;
    retryAfter?: string | null;
    instance?: unknown;
    errors?: unknown;
    locationId?: unknown;
  } = {},
): ApiResult<never> {
  const { message, showReference, canRetry } = getFailureMessage({
    type: parts.type,
    status,
    retryAfter: parts.retryAfter,
  });
  const match = typeof parts.instance === 'string' ? TRACE_INSTANCE.exec(parts.instance) : null;
  const errors = Array.isArray(parts.errors)
    ? parts.errors.flatMap((e) =>
        isRecord(e) && typeof e.parameter === 'string' ? [{ parameter: e.parameter }] : [],
      )
    : [];
  return {
    kind: 'failure',
    failure: {
      message,
      canRetry,
      ...(parts.type !== undefined && { type: parts.type }),
      ...(parts.type === ALREADY_FAVORITED &&
        typeof parts.locationId === 'string' &&
        parts.locationId !== '' && { locationId: parts.locationId }),
      ...(showReference && match && { reference: match[1] }),
      errors,
    },
  };
}

// 今の Next の API は type を付けない。422 はお気に入りの件数の上限だけ、409 は登録済みだけ
// （src/app/api/favorites/handlers/addFavorite.ts）。Next の API を Go に置き換えたら、この読み替えは消す。
function legacyType(status: number): string | undefined {
  if (status === 422) return '/problems/favorites-limit';
  if (status === 409) return ALREADY_FAVORITED;
  return undefined;
}

function readFailure(response: Response, text: string): ApiResult<never> {
  const retryAfter = response.headers.get('retry-after');
  const mediaType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/problem+json' && mediaType !== 'application/json') {
    return failure(response.status, { retryAfter });
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // 本文が JSON として読めないのは、ステータスで選ぶ
    body = undefined;
  }
  const record = isRecord(body) ? body : {};
  let type = typeof record.type === 'string' ? record.type : undefined;
  if (type === undefined && mediaType === 'application/json') type = legacyType(response.status);
  return failure(response.status, {
    type,
    retryAfter,
    instance: record.instance,
    errors: record.errors,
    locationId: record.locationId,
  });
}

// URL の問い合わせの部分（座標や検索の言葉）・本文・ヘッダーはログに残さない
const withoutQuery = (url: string) => url.split(/[?#]/)[0];

// 例外の message に URL（問い合わせつき）が入ることがあるので、「?」以降を伏せる。スタックは出さない
function safeError(err: unknown) {
  const e = err instanceof Error ? err : new Error(String(err));
  const cause = e.cause instanceof Error ? e.cause : undefined;
  const hide = (text: string) => text.replace(/\?[^\s"']*/g, '?…');
  return {
    name: e.name,
    message: hide(e.message),
    ...(cause && { cause: { name: cause.name, message: hide(cause.message) } }),
  };
}

/**
 * 画面から自分たちの API を呼ぶ。例外は投げない。
 * 取り消しは `init.signal` で見分ける。時間切れは `AbortSignal.timeout` を使う
 * （`controller.abort()` で作ると「取り消し」になり、失敗として出ない）。
 * 取り消し以外の例外（通信の切断も、使い方の誤りも TypeError で来る）は通信の失敗として返し、ログに残す。
 */
export async function requestApi<T = unknown>(
  url: string,
  init?: RequestInit,
): Promise<ApiResult<T>> {
  let response: Response;
  let text: string;
  // try で囲むのは fetch と本文の読み取りだけ。以降の自分たちのコードの誤りを通信の失敗にしない
  try {
    response = await fetch(url, init);
    text = await response.text();
  } catch (err) {
    if (isCallerAbort(init?.signal)) return { kind: 'aborted' };
    logger.error(
      { err: safeError(err), url: withoutQuery(url), method: init?.method ?? 'GET' },
      'API request failed before a response was read',
    );
    return failure(null);
  }
  if (!response.ok) return readFailure(response, text);
  if (text === '') return { kind: 'success', data: undefined as T };
  try {
    return { kind: 'success', data: JSON.parse(text) as T };
  } catch (err) {
    // 成功のステータスなのに JSON として読めない: 想定外として 500 と同じ扱い。本文そのものは残さない
    logger.error(
      {
        err: { name: err instanceof Error ? err.name : 'Error' },
        url: withoutQuery(url),
        status: response.status,
        contentType: response.headers.get('content-type'),
        bodyLength: text.length,
      },
      'API success response was not JSON',
    );
    return failure(500);
  }
}
