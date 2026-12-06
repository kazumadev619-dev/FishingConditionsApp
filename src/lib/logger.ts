import { isSpanContextValid, trace } from '@opentelemetry/api';
import pino from 'pino';

const isProduction = process.env.NODE_ENV === 'production';
const logLevel = process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug');

// 最後のラベルを英字にして、スタックトレースの「パッケージ名@1.2.3」を拾わない。
// 先頭の否定後読みは、長い文字列で照合が文字数の2乗にならないように、語の先頭からだけ試すためのもの
const EMAIL_PATTERN =
  /(?<![A-Za-z0-9._%+'-])[A-Za-z0-9._%+'-]+@(?:[A-Za-z0-9-]+\.)+(?:xn--[A-Za-z0-9-]+|[A-Za-z]{2,})/g;

const maskEmailsInText = (text: string) =>
  text.includes('@') ? text.replace(EMAIL_PATTERN, (email) => maskEmail(email)) : text;

// 元のオブジェクトは呼び出し元がこの後も使うので、書き換えずに写しを返す
function maskEmailsDeep(value: unknown, ancestors = new Set<object>()): unknown {
  if (typeof value === 'string') return maskEmailsInText(value);
  if (typeof value !== 'object' || value === null) return value;
  if ('toJSON' in value && typeof value.toJSON === 'function') {
    return maskEmailsDeep(value.toJSON(), ancestors);
  }
  if (ancestors.has(value)) return '[Circular]';

  ancestors.add(value);
  const masked = Array.isArray(value)
    ? value.map((item) => maskEmailsDeep(item, ancestors))
    : // 例外を直列化した結果は、type や message をプロトタイプではなく自身の列挙できる項目に持つ
      Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, maskEmailsDeep(item, ancestors)]),
      );
  ancestors.delete(value);
  return masked;
}

// 呼び出し元が email を伏せても、例外の文言に生のアドレスが入ることがある（#547）。
// pino は cause の message・stack を本体の message・stack につなぐので、直列化した後に伏せる
const serializeError = (error: Error) => maskEmailsDeep(pino.stdSerializers.err(error));

export const loggerOptions: pino.LoggerOptions = {
  level: logLevel,

  // 既定の数値だと Grafana の Loki が UNK と表示し、レベルで絞り込めない（#506）
  formatters: {
    level: (label) => ({ level: label }),
  },

  // 本番環境: JSON形式のみ（pretty OFF）
  // 開発環境: pino-prettyで読みやすい形式
  // target は絶対パスで渡す。名前だと next dev の再評価で解決に失敗し、以後 500 になる（#332）
  // node:module は静的に import しない（クライアントのビルドが落ちる）。ブラウザには transport が無いのでサーバーのみ
  transport:
    !isProduction && typeof window === 'undefined'
      ? {
          target: process
            .getBuiltinModule('node:module')
            .createRequire(import.meta.url)
            .resolve('pino-pretty'),
          options: {
            colorize: true,
            translateTime: 'SYS:standard',
            ignore: 'pid,hostname',
          },
        }
      : undefined, // 本番環境では transport を設定しない = 純粋なJSON出力

  // pino が既定で Error を展開するのは `err` キーだけ。呼び出し元の多くは
  // `{ error }` で渡しているので、こちらも展開しないと `"error":{}` になり
  // 失敗の理由がログに残らない（#294）
  serializers: {
    err: serializeError,
    error: serializeError,
    // pino はメッセージを省くと err.message を msg に写すので、msg も伏せる
    msg: maskEmailsDeep,
  },

  // Loki のログから Tempo のトレースへ辿れるように、スパンの中のログに ID を載せる（#283）。
  // SDK が動いていない環境（ローカル、テスト）ではスパンが無いので、何も足さない
  mixin() {
    const span = trace.getActiveSpan()?.spanContext();
    return span && isSpanContextValid(span) ? { trace_id: span.traceId, span_id: span.spanId } : {};
  },

  // センシティブ情報のマスキング
  redact: {
    paths: [
      'password',
      'password_hash',
      'token',
      'accessToken',
      'refreshToken',
      '*.password',
      '*.password_hash',
      '*.token',
    ],
    censor: '[REDACTED]',
  },

  // 基本情報の追加
  base: {
    env: process.env.NODE_ENV,
  },
};

export const logger = pino(loggerOptions);

/**
 * メールアドレスのマスキング用ヘルパー
 * @example maskEmail("test@example.com") -> "te***@example.com"
 */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '[INVALID_EMAIL]';
  return `${local.slice(0, 2)}***@${domain}`;
}
