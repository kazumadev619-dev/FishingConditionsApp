/**
 * apiErrorUtils の単体テスト（#428）
 *
 * 仕様の出典: docs/reference/api-error-handling.md「エラーの分類と扱い」および
 * 「エラー表示とログのヘルパー（src/lib/apiErrorUtils.ts）」。
 *
 * DB 接続エラーの実物形状は `@prisma/adapter-pg 7.10.1` + `pg 8.23.0` + `PrismaClient 7.10.1`
 * に対してローカルの閉鎖ポート・遅延 TCP サーバ・擬似 PostgreSQL wire protocol サーバで
 * 実際に発生させて採取した固定値を使用している（`src/lib/prismaConstraints.test.ts` と同流儀）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
import { ApiError, ApiErrorType } from './api/types';
import {
  createApiErrorResponse,
  createDatabaseErrorResponse,
  isDatabaseUnavailableError,
  logApiError,
  logDatabaseError,
} from './apiErrorUtils';
import { logger } from './logger';

vi.mock('./logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

afterEach(() => vi.clearAllMocks());

function knownError(code: string, message: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: '7.10.1',
    meta,
  });
}

// ---- @prisma/adapter-pg 7.10.1 + pg 8.23.0 で実測・採取した DB 障害エラー形状 ----

// localhost の閉鎖ポート（デュアルスタック AggregateError）で採取: P1001 にならず code='ECONNREFUSED' になる
const localhostConnRefused = knownError(
  'ECONNREFUSED',
  'Invalid `prisma.ports.findMany()` invocation',
  { modelName: 'ports' },
);

// SQLSTATE 57P01 (admin_shutdown) で採取: code='P2039' + driverAdapterError.cause.code='57P01'
const pgAdminShutdown57P01 = knownError(
  'P2039',
  'Database error. Code: `57P01`. Message: `terminating connection due to administrator command`',
  {
    modelName: 'ports',
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: {
        originalCode: '57P01',
        originalMessage: 'terminating connection due to administrator command',
        kind: 'postgres',
        code: '57P01',
        severity: 'FATAL',
        message: 'terminating connection due to administrator command',
      },
    },
  },
);

// SQLSTATE 57P03 (cannot_connect_now) で採取
const pgCannotConnectNow57P03 = knownError(
  'P2039',
  'Database error. Code: `57P03`. Message: `the database system is starting up`',
  {
    modelName: 'ports',
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: {
        originalCode: '57P03',
        kind: 'postgres',
        code: '57P03',
        severity: 'FATAL',
      },
    },
  },
);

// SQLSTATE 42601 (構文エラー = コードの誤り) で採取: 同じ P2039 だが 503 にしてはいけない
const pgSyntaxError42601 = knownError(
  'P2039',
  'Database error. Code: `42601`. Message: `syntax error at or near "BAD"`',
  {
    modelName: 'ports',
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: {
        originalCode: '42601',
        originalMessage: 'syntax error at or near "BAD"',
        kind: 'postgres',
        code: '42601',
        severity: 'ERROR',
      },
    },
  },
);

// meta.driverAdapterError.cause.originalCode にだけ SQLSTATE を持つ P2039（message には SQLSTATE を入れない）
function p2039WithSqlState(sqlState: string) {
  return knownError('P2039', 'Database error', {
    driverAdapterError: { cause: { originalCode: sqlState } },
  });
}

describe('apiErrorUtils（#428）', () => {
  it('logApiError は context に同名キー（timestamp 含む）が含まれていても固定フィールドを上書きさせない', () => {
    const error = new ApiError('upstream failed', ApiErrorType.SERVER_ERROR, 502, true);

    logApiError(error, {
      endpoint: '/api/weather',
      type: 'current',
      errorType: 'CUSTOM',
      statusCode: 200,
      message: 'forged',
      retryable: false,
      timestamp: 'forged',
    });

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'API_ERROR',
        errorType: ApiErrorType.SERVER_ERROR,
        statusCode: 502,
        message: 'upstream failed',
        retryable: true,
        endpoint: '/api/weather',
      }),
      'API request failed',
    );
    const loggedMeta = vi.mocked(logger.error).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(loggedMeta.timestamp).not.toBe('forged');
    expect(loggedMeta.timestamp).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
  });

  it('createApiErrorResponse は TIMEOUT を 504、上流 504 を含むそれ以外を 502 で返し extraFields で固定フィールドを上書きさせない', async () => {
    const timeoutRes = createApiErrorResponse(
      new ApiError('secret timeout', ApiErrorType.TIMEOUT, undefined, true),
    );
    const upstream504Res = createApiErrorResponse(
      new ApiError('secret upstream 504', ApiErrorType.SERVER_ERROR, 504, true),
      { endpoint: '/api/weather' },
      {
        success: false,
        error: 'override',
        code: 'OVERRIDE',
        retryable: false,
      },
    );
    const clientRes = createApiErrorResponse(
      new ApiError('unauthorized', ApiErrorType.CLIENT_ERROR, 401, false),
    );

    expect(timeoutRes.status).toBe(504);
    expect(clientRes.status).toBe(502);
    expect(upstream504Res.status).toBe(502);

    const body = await upstream504Res.json();
    expect(body).toEqual({
      success: false,
      error: 'サーバーで問題が発生しました。サポートに連絡してください。',
      code: ApiErrorType.SERVER_ERROR,
      retryable: true,
    });
    expect(JSON.stringify(body)).not.toContain('secret upstream 504');

    const clientBody = await clientRes.json();
    expect(clientBody).toEqual({
      error: '一時的に利用できません。時間をおいて再度お試しください。',
      code: ApiErrorType.CLIENT_ERROR,
      retryable: false,
    });
    expect(JSON.stringify(clientBody)).not.toContain('unauthorized');
  });

  it.each([
    'P1000',
    'P1001',
    'P1002',
    'P1003',
    'P1008',
    'P1010',
    'P1011',
    'P1017',
    'P2024',
    'P2037',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ENOTFOUND',
    'ECONNRESET',
    'EHOSTUNREACH',
    'ENETUNREACH',
  ])('isDatabaseUnavailableError は Prisma/ソケット接続系エラー %s を true と判定する', (code) => {
    expect(isDatabaseUnavailableError(knownError(code, 'db error'))).toBe(true);
  });

  it.each([
    ['localhost 閉鎖ポート（ECONNREFUSED）', localhostConnRefused],
    ['SQLSTATE 57P01 (P2039 / admin_shutdown)', pgAdminShutdown57P01],
    ['SQLSTATE 57P03 (P2039 / cannot_connect_now)', pgCannotConnectNow57P03],
    [
      'pg TCP 接続タイムアウト（生の Error）',
      new Error('Connection terminated due to connection timeout'),
    ],
    ['pg-pool プール枯渇（生の Error）', new Error('timeout exceeded when trying to connect')],
    ['pg 途中切断（生の Error）', new Error('Connection terminated unexpectedly')],
    ['pg 明示終了時の切断（生の Error）', new Error('Connection terminated')],
    [
      'pg の接続が壊れたあとのクエリ（トランザクション中）',
      new Error('Client has encountered a connection error and is not queryable'),
    ],
    ['pg の query_timeout（#546）', new Error('Query read timeout')],
    [
      'トランザクションの開始待ちの時間切れ（P2028、#546）',
      knownError(
        'P2028',
        'Transaction API error: Unable to start a transaction in the given time.',
      ),
    ],
    [
      'トランザクションの実行の時間切れ（P2028、#546）',
      knownError(
        'P2028',
        'Transaction API error: A commit cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 5002 ms passed since the start of the transaction.',
      ),
    ],
    [
      'トランザクションの実行の時間切れ（P2028、操作名に空白がある batch query、#546）',
      knownError(
        'P2028',
        'Transaction API error: A batch query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 5002 ms passed since the start of the transaction.',
      ),
    ],
    ['P2039 / SQLSTATE 57P02', p2039WithSqlState('57P02')],
    ['P2039 / SQLSTATE 53400', p2039WithSqlState('53400')],
    ['P2039 / SQLSTATE 53300', p2039WithSqlState('53300')],
    ['P2039 / SQLSTATE 08006', p2039WithSqlState('08006')],
    ['P2039 / SQLSTATE 08001', p2039WithSqlState('08001')],
  ])('実測の DB 障害形状を 503 / DB_ERROR として捕捉する: %s', (_label, err) => {
    expect(isDatabaseUnavailableError(err)).toBe(true);

    const response = createDatabaseErrorResponse(err, { endpoint: '/api/ports' });
    expect(response?.status).toBe(503);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'DB_ERROR', err }),
      'Database request failed',
    );
  });

  it('isDatabaseUnavailableError と createDatabaseErrorResponse は errorCode なしの PrismaClientInitializationError でも true / 503 になる', () => {
    const initError = new Prisma.PrismaClientInitializationError('db init failed', '7.10.1');

    expect(isDatabaseUnavailableError(initError)).toBe(true);

    const response = createDatabaseErrorResponse(initError, { endpoint: '/api/ports' });

    expect(response?.status).toBe(503);
    const loggedMeta = vi.mocked(logger.error).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(loggedMeta).toMatchObject({
      type: 'DB_ERROR',
      err: initError,
      endpoint: '/api/ports',
    });
    expect('code' in loggedMeta).toBe(false);
  });

  it('isDatabaseUnavailableError / createDatabaseErrorResponse は非接続エラーで false / null を返しログを出さない', () => {
    const uniqueErr = knownError('P2002', 'unique');
    const notFoundErr = knownError('P2025', 'not found');
    const tableMissingErr = knownError('P2021', 'table does not exist');
    const emptyP2039Err = knownError('P2039', 'Database error');
    // message に一時的な障害の SQLSTATE があっても、meta が無ければ解析せず 500 に倒す
    const messageOnlyP2039Err = knownError('P2039', 'Database error. Code: `57P01`. Message: `x`');
    const nonTransientP2039Err = p2039WithSqlState('23505');
    // 57 クラスでも 57P01〜57P03 以外（57014 query_canceled など）は一時的な障害にしない
    const queryCanceledP2039Err = p2039WithSqlState('57014');
    const unknownErr = new Prisma.PrismaClientUnknownRequestError('unknown', {
      clientVersion: '7.10.1',
    });
    const validationErr = new Prisma.PrismaClientValidationError('invalid', {
      clientVersion: '7.10.1',
    });
    const plainErr = new Error('bug');
    const partialPgLikeErr = new Error('unexpected error: Connection terminated unexpectedly');
    const subclassErr = new TypeError('Connection terminated');

    // P2028 はコードの誤りにも使われる。時間切れ以外は DB 障害にしない（#546）
    const closedTxErr = knownError(
      'P2028',
      'Transaction API error: Transaction already closed: A query cannot be executed on a committed transaction.',
    );
    const missingTxErr = knownError('P2028', 'Transaction API error: Transaction not found.');

    // 時間切れの文言があっても、P2028 でなければ DB 障害にしない
    const otherCodeTimeoutMessageErr = knownError(
      'P2002',
      'Transaction API error: Unable to start a transaction in the given time.',
    );

    for (const err of [
      otherCodeTimeoutMessageErr,
      closedTxErr,
      missingTxErr,
      uniqueErr,
      notFoundErr,
      tableMissingErr,
      pgSyntaxError42601,
      emptyP2039Err,
      messageOnlyP2039Err,
      nonTransientP2039Err,
      queryCanceledP2039Err,
      unknownErr,
      validationErr,
      plainErr,
      partialPgLikeErr,
      subclassErr,
    ]) {
      expect(isDatabaseUnavailableError(err)).toBe(false);
      expect(createDatabaseErrorResponse(err)).toBeNull();
    }
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    ['pg の生の Error', new Error('Connection terminated')],
    [
      'errorCode なしの PrismaClientInitializationError',
      new Prisma.PrismaClientInitializationError('db init failed', '7.10.1'),
    ],
  ])('例外に code が無いとき context の code はログに出ない（#474）: %s', (_label, err) => {
    createDatabaseErrorResponse(err, { endpoint: '/api/ports', code: 'FORGED' });

    const loggedMeta = vi.mocked(logger.error).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(loggedMeta).toMatchObject({ type: 'DB_ERROR', endpoint: '/api/ports', err });
    expect('code' in loggedMeta).toBe(false);
  });

  it('例外に code があるとき context の code では上書きできない（#474）', () => {
    createDatabaseErrorResponse(knownError('P1001', 'db down'), { code: 'FORGED' });

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'P1001' }),
      'Database request failed',
    );
  });

  it('呼び出し元の context は書き換えない（#474）', () => {
    const context = { endpoint: '/api/ports', code: 'CALLER' };

    createDatabaseErrorResponse(knownError('P1001', 'db down'), context);

    expect(context).toEqual({ endpoint: '/api/ports', code: 'CALLER' });
  });

  it('context に err があっても、ログの err は例外になる（#474）', () => {
    const error = knownError('P1001', 'db down');

    createDatabaseErrorResponse(error, { err: 'FORGED' });

    const loggedMeta = vi.mocked(logger.error).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(loggedMeta.err).toBe(error);
  });

  it('PrismaClientInitializationError の errorCode はログの code に出る（#474）', () => {
    const error = new Prisma.PrismaClientInitializationError('db init failed', '7.10.1', 'P1001');

    createDatabaseErrorResponse(error);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'P1001' }),
      'Database request failed',
    );
  });

  it('createDatabaseErrorResponse は DB 障害時に type: DB_ERROR を保持して 503 を返す', () => {
    const error = knownError('P1001', 'db down');

    const response = createDatabaseErrorResponse(error, { type: 'override-attempt' });

    expect(response?.status).toBe(503);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'DB_ERROR', code: 'P1001', err: error }),
      'Database request failed',
    );
  });
});

// 仕様: api-error-handling.md「エラー表示とログのヘルパー」の logDatabaseError
describe('logDatabaseError', () => {
  it('DB 障害なら DB_ERROR のログを 1 件出して true を返す', () => {
    const error = knownError('P1001', 'db down');

    const result = logDatabaseError(error, {
      operation: 'signup',
      type: 'FORGED',
      code: 'FORGED',
      err: 'FORGED',
    });

    expect(result).toBe(true);
    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [
        { operation: 'signup', type: 'DB_ERROR', code: 'P1001', err: error },
        'Database request failed',
      ],
    ]);
  });

  it('DB 障害でなければ何も出さずに false を返す', () => {
    expect(logDatabaseError(new Error('bug'), { operation: 'signup' })).toBe(false);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

// 仕様: api-error-handling.md の createDatabaseErrorResponse
describe('createDatabaseErrorResponse の応答本文', () => {
  it('固定の文言と code: DB_UNAVAILABLE を返し、例外の内容は出さない', async () => {
    const response = createDatabaseErrorResponse(knownError('P1001', 'db down'));

    await expect(response?.json()).resolves.toEqual({
      error: '一時的に利用できません。時間をおいて再度お試しください。',
      code: 'DB_UNAVAILABLE',
    });
  });
});
