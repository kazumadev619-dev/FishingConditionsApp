import { isSpanContextValid, trace } from '@opentelemetry/api';
import pino from 'pino';

const isProduction = process.env.NODE_ENV === 'production';
const logLevel = process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug');

// 最後のラベルを英字にして、スタックトレースの「パッケージ名@1.2.3」を拾わない。
// 先頭の否定後読みは、長い文字列で照合が文字数の2乗にならないように、語の先頭からだけ試すためのもの
const EMAIL_PATTERN =
  /(?:(?<![A-Za-z0-9._%+'-])[A-Za-z0-9._%+'-]+|"[^"@\r\n]+")@(?:[A-Za-z0-9-]+\.)+(?:xn--[A-Za-z0-9-]+|[A-Za-z]{2,})/g;

const maskEmailsInText = (text: string) =>
  text.includes('@') ? text.replace(EMAIL_PATTERN, (email) => maskEmail(email)) : text;

// 伏せられない値（getter や toJSON が例外を投げる）の代わりに出す。元の値は出さない
const UNSERIALIZABLE = '[Unserializable]';

// 元のオブジェクトは呼び出し元がこの後も使うので、書き換えずに写しを返す。
// ログの出力で例外を出さない（素の pino は出さないので、退行にしない）。
// ancestors には toJSON を呼ぶ前に入れる。toJSON が this や this を含む値を返しても、循環として止める
function maskEmailsDeep(value: unknown, ancestors = new Set<object>()): unknown {
  if (typeof value === 'string') return maskEmailsInText(value);
  if (typeof value !== 'object' || value === null) return value;
  if (ancestors.has(value)) return '[Circular]';

  ancestors.add(value);
  try {
    if ('toJSON' in value && typeof value.toJSON === 'function') {
      const json: unknown = value.toJSON();
      // this を返すときは、JSON.stringify と同じく自身の項目を出す
      if (json !== value) return maskEmailsDeep(json, ancestors);
    }
    return Array.isArray(value)
      ? value.map((item) => maskEmailsDeep(item, ancestors))
      : // 例外を直列化した結果は、type や message をプロトタイプではなく自身の列挙できる項目に持つ
        Object.fromEntries(
          Object.entries(value).map(([key, item]) => [key, maskEmailsDeep(item, ancestors)]),
        );
  } catch {
    // 例外の文言にもアドレスが入りうるので、握りつぶして固定の文字列にする（ログに出さない）
    return UNSERIALIZABLE;
  } finally {
    ancestors.delete(value);
  }
}

// 呼び出し元が email を伏せても、例外の文言に生のアドレスが入ることがある（#547）。
// pino は cause の message・stack を本体の message・stack につなぐので、直列化した後に伏せる
// pino.stdSerializers.err が項目を読む段階でも、getter が例外を投げうる（maskEmailsDeep の外）
function serializeError(error: Error): unknown {
  try {
    return maskEmailsDeep(pino.stdSerializers.err(error));
  } catch {
    return UNSERIALIZABLE;
  }
}

export const loggerOptions: pino.LoggerOptions = {
  level: logLevel,

  // 既定の数値だと Grafana の Loki が UNK と表示し、レベルで絞り込めない（#506）
  formatters: {
    level: (label) => ({ level: label }),
    // 呼び出し元の書き忘れに頼らず、全項目のメールアドレスを伏せる（#561）。
    // serializers より先に呼ばれるので、err・error は Error のまま serializeError に渡す
    log: (object) =>
      Object.fromEntries(
        Object.entries(object).map(([key, value]) => [
          key,
          key === 'err' || key === 'error' ? value : maskEmailsDeep(value),
        ]),
      ),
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
