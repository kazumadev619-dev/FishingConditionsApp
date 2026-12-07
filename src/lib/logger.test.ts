import { context, INVALID_SPAN_CONTEXT, TraceFlags, trace } from '@opentelemetry/api';
import { StackContextManager } from '@opentelemetry/sdk-trace';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loggerOptions } from './logger';

// 本物の logger は開発時 pino-pretty の transport（別スレッド）に書くので、
// 同じ設定で出力先だけ差し替えて JSON を取り出す
function captureLine(log: (l: pino.Logger) => void): Record<string, unknown> {
  const lines: string[] = [];
  log(pino({ ...loggerOptions, transport: undefined }, { write: (s: string) => lines.push(s) }));
  return JSON.parse(lines[0] ?? '');
}

describe('logger の error キー（#294）', () => {
  it('Error を渡すと message と stack が残る', () => {
    const out = captureLine((l) => l.error({ error: new Error('boom') }, 'failed'));
    expect(out.error).toMatchObject({ type: 'Error', message: 'boom' });
    expect((out.error as { stack: string }).stack).toContain('Error: boom');
  });

  it('Error でない値はそのまま残る', () => {
    const out = captureLine((l) => l.error({ error: 'plain' }, 'failed'));
    expect(out.error).toBe('plain');
  });
});

// 期待値は issue #506 から決める。数値のままだと Grafana で UNK になり、Loki で絞り込めない
describe('logger の level（#506）', () => {
  it.each(['info', 'warn', 'error'] as const)('%s は level を文字列で出す', (level) => {
    expect(captureLine((l) => l[level]('hello')).level).toBe(level);
  });
});

// 期待値は issue #283 の「着手前の決定（2026-11-27）」から決める。Loki のログから Tempo のトレースへ辿れるように、
// 有効なスパンの中で出したログには trace_id と span_id を載せる。キー名は OTel のログの仕様に合わせる。
describe('logger の trace_id（#283）', () => {
  const spanContext = {
    traceId: '0af7651916cd43dd8448eb211c80319c',
    spanId: 'b7ad6b7169203331',
    traceFlags: TraceFlags.SAMPLED,
  };

  beforeAll(() => {
    context.setGlobalContextManager(new StackContextManager().enable());
  });
  afterAll(() => {
    context.disable();
  });

  it('スパンの中では trace_id と span_id を載せる', () => {
    const out = context.with(trace.setSpanContext(context.active(), spanContext), () =>
      captureLine((l) => l.info('hello')),
    );
    expect(out).toMatchObject({ trace_id: spanContext.traceId, span_id: spanContext.spanId });
  });

  // SDK が動いていないと、Next のスパンは中身が 0 の無効な ID になる。それを載せない
  it('無効なスパン（ID が 0）では載せない', () => {
    const out = context.with(trace.setSpanContext(context.active(), INVALID_SPAN_CONTEXT), () =>
      captureLine((l) => l.info('hello')),
    );
    expect(out).not.toHaveProperty('trace_id');
  });

  it('スパンの外では載せない', () => {
    const out = captureLine((l) => l.info('hello'));
    expect(out).not.toHaveProperty('trace_id');
    expect(out).not.toHaveProperty('span_id');
  });
});

// 期待値は issue #547（案A）から決める。err・error の message・stack・cause にメールアドレスが混じっても、
// 出力に生の値を残さない。伏せた形は maskEmail と同じ（先頭2文字 + *** + ドメイン）
describe('logger の例外出力のメールアドレス（#547）', () => {
  const email = 'alice.secret@example.com';
  const masked = 'al***@example.com';

  it.each(['err', 'error'])('%s の message と stack を伏せる', (key) => {
    const out = captureLine((l) => l.error({ [key]: new Error(`failed for ${email}`) }, 'failed'));
    const logged = out[key] as { message: string; stack: string };

    expect(logged.message).toBe(`failed for ${masked}`);
    expect(logged.stack).toContain(`failed for ${masked}`);
    expect(JSON.stringify(out)).not.toContain(email);
  });

  it('1つの文字列に複数あっても、すべて伏せる', () => {
    const out = captureLine((l) => l.error({ error: `${email}, bob@example.co.jp` }, 'failed'));

    expect(out.error).toBe(`${masked}, bo***@example.co.jp`);
  });

  it('cause の message と stack を伏せる', () => {
    const error = new Error('outer', {
      cause: new Error('middle', { cause: new Error(`Key (email)=(${email}) already exists`) }),
    });
    const out = captureLine((l) => l.error({ error }, 'failed'));

    expect(JSON.stringify(out)).toContain(`Key (email)=(${masked})`);
    expect(JSON.stringify(out)).not.toContain(email);
  });

  // Resend のエラー応答（Error でないオブジェクト）、Prisma の meta、AggregateError、Error でない cause
  it.each([
    ['プレーンオブジェクト', { name: 'validation_error', message: `Invalid to: ${email}` }],
    ['文字列', `failed for ${email}`],
    ['例外の追加の項目', Object.assign(new Error('x'), { meta: { target: [email] } })],
    // コンストラクタに渡した Error でない cause は出力に載らないので、代入した形で確かめる
    ['代入した Error でない cause', Object.assign(new Error('x'), { cause: { detail: email } })],
    ['AggregateError', new AggregateError([new Error(email)], 'many')],
  ])('%sの中のメールアドレスも伏せる', (_case, error) => {
    const out = captureLine((l) => l.error({ error }, 'failed'));

    expect(JSON.stringify(out)).toContain(masked);
    expect(JSON.stringify(out)).not.toContain(email);
  });

  // pino はメッセージを省くと err.message を msg に写す
  it.each([
    ['{ err } だけ', (l: pino.Logger) => l.error({ err: new Error(`failed for ${email}`) })],
    ['Error を直接', (l: pino.Logger) => l.error(new Error(`failed for ${email}`))],
  ])('%sを渡したときの msg も伏せる', (_case, log) => {
    const out = captureLine(log);

    expect(out.msg).toBe(`failed for ${masked}`);
    expect(JSON.stringify(out)).not.toContain(email);
  });

  it('循環する参照があっても出力でき、伏せる', () => {
    const error: Record<string, unknown> = { detail: email };
    error.self = error;
    const out = captureLine((l) => l.error({ error }, 'failed'));

    expect(out.error).toEqual({ detail: masked, self: '[Circular]' });
  });

  // 期待値の出どころ: observability.md の「入れ子まで対象」と、PR 本文の「循環参照は [Circular] にする」。
  // 同じオブジェクトを兄弟に2回持つだけでは循環ではないので、どちらも中身を残して伏せる
  it.each([
    ['オブジェクトの値', (shared: object) => ({ first: shared, second: shared })],
    ['配列の要素', (shared: object) => [shared, shared]],
  ])('循環でない共有参照（%s）は、2回目も [Circular] にせず伏せる', (_case, build) => {
    const out = captureLine((l) => l.error({ error: build({ detail: email }) }, 'failed'));

    expect(JSON.stringify(out.error)).not.toContain('[Circular]');
    expect(JSON.stringify(out.error)).not.toContain(email);
    expect(JSON.stringify(out.error).split(masked)).toHaveLength(3);
  });

  // 守る状態: 調査に使うスタックトレースの「パッケージ名@版」や、日付などの値を壊さない
  it('メールアドレスでない値は変えない', () => {
    const error = {
      path: 'node_modules/pkg@10.20.30/index.js',
      at: new Date(0),
      count: 2,
      no: null,
    };
    const out = captureLine((l) => l.error({ error }, 'failed'));

    expect(out.error).toEqual({ ...error, at: '1970-01-01T00:00:00.000Z' });
  });

  it('渡したオブジェクトは書き換えない', () => {
    const error = new Error(`failed for ${email}`);
    // message を持たない値は pino が写さず、そのまま伏せる処理に届く
    const response = { detail: email };
    captureLine((l) => l.error({ err: error, error: response }, 'failed'));

    expect(error.message).toBe(`failed for ${email}`);
    expect(response.detail).toBe(email);
  });
});

// 期待値は issue #561 のオーナー決定「ログの全項目の文字列でメールアドレスを伏せる」から決める
describe('logger の全項目のメールアドレス（#561）', () => {
  const email = 'alice.secret@example.com';
  const masked = 'al***@example.com';

  // logApiError の message、client-errors の clientError、maskEmail を忘れた email を想定した形
  it.each([
    ['message', `Invalid to: ${email}`, `Invalid to: ${masked}`],
    ['email', email, masked],
    ['clientError', { message: email, stack: [email] }, { message: masked, stack: [masked] }],
  ])('%s の値を伏せる', (key, value, expected) => {
    const out = captureLine((l) => l.error({ [key]: value }, 'failed'));

    expect(out[key]).toEqual(expected);
  });

  it('渡したオブジェクトは書き換えない', () => {
    const logged = { clientError: { message: email } };
    captureLine((l) => l.error(logged, 'failed'));

    expect(logged).toEqual({ clientError: { message: email } });
  });
});

// 守る状態: パスワードやトークンの値がログに残らないこと。
// 期待値は docs/reference/observability.md「秘密の値」の8パスから決める（#366）
describe('logger の秘密の値（#366）', () => {
  const secret = 'dummy-not-a-real-secret';

  it.each(['password', 'password_hash', 'token', 'accessToken', 'refreshToken'])(
    '一番上の %s を [REDACTED] にする',
    (key) => {
      const out = captureLine((l) => l.info({ [key]: secret }, 'hello'));

      expect(out[key]).toBe('[REDACTED]');
      expect(JSON.stringify(out)).not.toContain(secret);
    },
  );

  it.each(['password', 'password_hash', 'token'])('1段下の %s を [REDACTED] にする', (key) => {
    const out = captureLine((l) => l.info({ user: { [key]: secret } }, 'hello'));

    expect(out.user).toEqual({ [key]: '[REDACTED]' });
  });
});

// 守る状態: 例外の文言には外部の入力が入りうるので、長い文字列でもログ出力で処理が止まらない（#547）
describe('logger の例外出力の処理時間（#547）', () => {
  it('@ を含む長い文字列でも、時間内に出力できる', { timeout: 2000 }, () => {
    const out = captureLine((l) => l.error({ error: `${'a'.repeat(200_000)}@` }, 'failed'));

    expect(out.error).toHaveLength(200_001);
  });
});
