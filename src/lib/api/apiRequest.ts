// 画面（ブラウザ）から自分たちの API を呼び、応答を読む共通関数。issue #583「39-4」、ADR-014 の3節による。
// 例外を投げず、成功・失敗・取り消しを kind で見分けられる値を返す。
// 応答の文・例外の文・detail・title は画面に出さない決まりなので、返さない。
import { getFailureMessage } from '@/lib/utils/failureMessage';

export type ApiFailure = {
  message: string;
  canRetry: boolean;
  /** problem+json の `type`（今の Next の形で読み替えたものを含む） */
  type?: string;
  /** お問い合わせ番号。出すと決まった失敗で、instance が /errors/{trace_id} の形のときだけ入る */
  reference?: string;
  /** 項目の名前だけ。文は入れない */
  errors: { parameter: string }[];
};

export type ApiResult<T> =
  | { kind: 'success'; data: T }
  | { kind: 'failure'; failure: ApiFailure }
  | { kind: 'aborted' };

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
  parts: { type?: string; retryAfter?: string | null; instance?: unknown; errors?: unknown } = {},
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
      ...(showReference && match && { reference: match[1] }),
      errors,
    },
  };
}

// 今の Next の API は type を付けない。422 はお気に入りの件数の上限だけ、409 は登録済みだけ
// （src/app/api/favorites/handlers/addFavorite.ts）。Next の API を Go に置き換えたら、この読み替えは消す。
function legacyType(status: number): string | undefined {
  if (status === 422) return '/problems/favorites-limit';
  if (status === 409) return '/problems/already-favorited';
  return undefined;
}

async function readFailure(response: Response): Promise<ApiResult<never>> {
  const retryAfter = response.headers.get('retry-after');
  const mediaType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/problem+json' && mediaType !== 'application/json') {
    return failure(response.status, { retryAfter });
  }
  let body: unknown;
  try {
    body = JSON.parse(await response.text());
  } catch (error) {
    // 本文が JSON として読めないのは、ステータスで選ぶ。読んでいる途中の切断・取り消しは呼び出し元で扱う
    if (error instanceof SyntaxError) body = undefined;
    else throw error;
  }
  const record = isRecord(body) ? body : {};
  let type = typeof record.type === 'string' ? record.type : undefined;
  if (type === undefined && mediaType === 'application/json') type = legacyType(response.status);
  return failure(response.status, {
    type,
    retryAfter,
    instance: record.instance,
    errors: record.errors,
  });
}

export async function requestApi<T = unknown>(
  url: string,
  init?: RequestInit,
): Promise<ApiResult<T>> {
  try {
    const response = await fetch(url, init);
    if (!response.ok) return await readFailure(response);
    const text = await response.text();
    if (text === '') return { kind: 'success', data: undefined as T };
    try {
      return { kind: 'success', data: JSON.parse(text) as T };
    } catch {
      // 成功のステータスなのに JSON として読めない: 想定外として 500 と同じ扱い
      return failure(500);
    }
  } catch {
    // fetch の失敗と、本文を読んでいる途中の切断・取り消し。例外の文は画面に出さない
    return isCallerAbort(init?.signal) ? { kind: 'aborted' } : failure(null);
  }
}
