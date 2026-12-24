export enum ApiErrorType {
  TIMEOUT = 'TIMEOUT',
  RATE_LIMITED = 'RATE_LIMITED',
  SERVER_ERROR = 'SERVER_ERROR',
  CLIENT_ERROR = 'CLIENT_ERROR',
  NETWORK_ERROR = 'NETWORK_ERROR',
}

export class ApiError extends Error {
  constructor(
    message: string,
    public type: ApiErrorType,
    public statusCode?: number,
    public retryable: boolean = false,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface RequestOptions {
  params?: Record<string, string>;
  /** HTTP 1回ごと（自動リトライを含む）に、送る直前に呼ぶ。投げると送らず、リトライもしない */
  beforeSend?: () => Promise<void>;
}

// 429 は入れない。絞られている上流を叩き直すと呼び出しが増えるだけ
export const RETRYABLE_STATUS_CODES = [408, 500, 502, 503, 504];

/** Go を呼ぶための設定（接続先、内部トークンの鍵）の誤り。コードの誤りとは分けて扱う（#536） */
export class FishingApiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FishingApiConfigError';
  }
}

/** tide736 が知らない港コード。上流の障害ではなく入力の誤りなので、ApiError にしない（#479） */
export class UnknownPortError extends Error {
  constructor() {
    super('Unknown prefectureCode or portCode');
    this.name = 'UnknownPortError';
  }
}
