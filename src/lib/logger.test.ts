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

// 反証テスト。実装者とは別のエージェント（antigravity gemini-4-neon-high）が、
// issue #547 と docs/reference/observability.md の仕様から破りにいく入力を先に設計し、
// 実装を確認して狙いを足して作成した（PR #560、testing-policy 7節）。
// 守る状態（issue #547・docs/reference/observability.md「ログの中のメールアドレス」）:
// - err・error キーに渡した値と、メッセージ（msg）の中のメールアドレスは、
//   先頭2文字 + *** + ドメイン（al***@example.com）の形に伏せて出し、生のアドレスを残さない。
// - 例外の message・stack・cause・追加の項目と、Error でない値の入れ子まで対象にする。
// - ほかのキーの値も伏せる（#561）。対象外: オブジェクトのキー名、URL エンコード（%40）、英数字以外の文字を含むドメイン。
describe('反証: logger の例外出力と msg のメールアドレス伏せ（#547）', () => {
  function captureLines(log: (l: pino.Logger) => void): string[] {
    const lines: string[] = [];
    log(
      pino(
        { ...loggerOptions, transport: undefined, level: 'info' },
        {
          write: (s: string) => lines.push(...s.split('\n').filter(Boolean)),
        },
      ),
    );
    return lines;
  }

  // ファイルの先頭の captureLine と違い、出力が1行だけなのも確かめる
  function captureLine(log: (l: pino.Logger) => void): Record<string, unknown> {
    const lines = captureLines(log);
    expect(lines).toHaveLength(1);
    return JSON.parse(lines[0] as string);
  }

  describe('メールアドレスの形の多様さ', () => {
    it.each([
      ['大文字混在', 'Alice.Secret@Example.COM', 'Al***@Example.COM'],
      ['+タグ付き', 'alice+fishing-2026@example.com', 'al***@example.com'],
      [
        '多段サブドメイン',
        'alice.secret@mail.sub-1.example.co.jp',
        'al***@mail.sub-1.example.co.jp',
      ],
      [
        'Punycode ドメイン',
        'alice.secret@xn--eckwd4c7cu47r2wf.jp',
        'al***@xn--eckwd4c7cu47r2wf.jp',
      ],
      ['Punycode TLD', 'alice.secret@example.xn--q9jyb4c', 'al***@example.xn--q9jyb4c'],
      ['大文字 Punycode TLD', 'alice.secret@EXAMPLE.XN--Q9JYB4C', 'al***@EXAMPLE.XN--Q9JYB4C'],
      ['1文字ローカル部', 'a@example.com', 'a***@example.com'],
      ['2文字ローカル部', 'ab@example.com', 'ab***@example.com'],
      ['ローカル部にアンダースコアと数字', 'user_99-test@example.org', 'us***@example.org'],
      ['ローカル部にアポストロフィ', "o'connor@example.com", "o'***@example.com"],
    ])('%s のアドレスを伏せる', (_label, raw, expected) => {
      const out = captureLine((l) => l.error({ err: new Error(`failed for ${raw}`) }, 'failed'));
      const serialized = JSON.stringify(out);

      expect((out.err as { message: string }).message).toBe(`failed for ${expected}`);
      expect(serialized).not.toContain(raw);
    });

    it('引用符で囲まれたローカル部（RFC 5321 形式）を生のまま残さない', () => {
      const raw1 = '"alice.secret"@example.com';
      const raw2 = '"alice secret"@example.com';
      const out = captureLine((l) =>
        l.error({ err: new Error(`bounce for ${raw1} and ${raw2}`) }, 'failed'),
      );
      const serialized = JSON.stringify(out);

      expect(serialized).not.toContain('alice.secret');
      expect(serialized).not.toContain('alice secret');
    });

    it('改行・タブ・NUL・日本語・記号に隣接したメールアドレスを伏せる', () => {
      const raw1 = 'alice.secret@example.com';
      const raw2 = 'bob.secret@example.org';
      const raw3 = 'carol.secret@example.net';
      const raw4 = 'dave.secret@example.jp';
      const message = [
        `ユーザー${raw1}の登録に失敗`,
        `\n${raw2}\r\n`,
        `\t${raw3}\u0000end`,
        `https://example.com/verify?email=${raw4}&token=abc`,
        `{"email":"${raw1}"}`,
        `Key (email)=(${raw2}) already exists.`,
      ].join(' ');

      const out = captureLine((l) => l.error({ error: new Error(message) }, 'failed'));
      const logged = (out.error as { message: string }).message;
      const serialized = JSON.stringify(out);

      expect(logged).toContain('ユーザーal***@example.comの登録に失敗');
      expect(logged).toContain('\nbo***@example.org\r\n');
      expect(logged).toContain('\tca***@example.net\u0000end');
      expect(logged).toContain('email=da***@example.jp&token=abc');
      expect(logged).toContain('{"email":"al***@example.com"}');
      expect(logged).toContain('Key (email)=(bo***@example.org) already exists.');
      for (const raw of [raw1, raw2, raw3, raw4]) {
        expect(serialized).not.toContain(raw);
      }
    });

    it('改行と偽の JSON を混ぜた例外でも1行 JSON のまま全アドレスを伏せる', () => {
      const forged =
        'alice.secret@example.com"}\n{"level":"info","msg":"forged bob.secret@example.org"}';
      const lines = captureLines((l) => l.error({ err: new Error(forged) }, 'failed'));

      expect(lines).toHaveLength(1);
      const out = JSON.parse(lines[0] as string);
      expect(out.level).toBe('error');
      expect(lines[0]).not.toContain('alice.secret@example.com');
      expect(lines[0]).not.toContain('bob.secret@example.org');
    });
  });

  describe('メッセージ（msg）と呼び出し方の多様さ', () => {
    it('文字列だけの呼び出し（msg）のメールアドレスを伏せる', () => {
      const out = captureLine((l) => l.error('Failed for alice.secret@example.com'));

      expect(out.msg).toBe('Failed for al***@example.com');
      expect(JSON.stringify(out)).not.toContain('alice.secret@example.com');
    });

    it('info レベルの msg に含まれるメールアドレスを伏せる', () => {
      const out = captureLine((l) => l.info('Verification resent to alice.secret@example.com'));

      expect(out.msg).toBe('Verification resent to al***@example.com');
      expect(JSON.stringify(out)).not.toContain('alice.secret@example.com');
    });

    it('第1引数に err / error、第2引数に msg を渡したとき両方伏せる', () => {
      const out = captureLine((l) =>
        l.error(
          { err: new Error('db error for alice.secret@example.com') },
          'Signup failed for bob.secret@example.org',
        ),
      );
      const serialized = JSON.stringify(out);

      expect((out.err as { message: string }).message).toBe('db error for al***@example.com');
      expect(out.msg).toBe('Signup failed for bo***@example.org');
      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).not.toContain('bob.secret@example.org');
    });

    it('pino の printf 補間（%s）で msg に展開されたメールアドレスを伏せる', () => {
      const out = captureLine((l) =>
        l.error(
          'Lookup failed for %s and %s@%s',
          'alice.secret@example.com',
          'bob.secret',
          'example.org',
        ),
      );
      const serialized = JSON.stringify(out);

      expect(out.msg).toBe('Lookup failed for al***@example.com and bo***@example.org');
      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).not.toContain('bob.secret@example.org');
    });

    it('child logger の bindings（err / error）とログの両方で伏せる', () => {
      const out = captureLine((l) => {
        const child = l.child({
          requestId: 'req-1',
          err: new Error('binding alice.secret@example.com'),
        });
        child.error(
          { error: new Error('failed for bob.secret@example.org') },
          'handler failed for carol.secret@example.net',
        );
      });
      const serialized = JSON.stringify(out);

      expect((out.err as { message: string }).message).toBe('binding al***@example.com');
      expect((out.error as { message: string }).message).toBe('failed for bo***@example.org');
      expect(out.msg).toBe('handler failed for ca***@example.net');
      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).not.toContain('bob.secret@example.org');
      expect(serialized).not.toContain('carol.secret@example.net');
    });
  });

  describe('Error・AggregateError・入れ子・循環・共有参照', () => {
    it('AggregateError の中の cause 連鎖やネストした AggregateError も伏せる', () => {
      const aggWithCause = new AggregateError(
        [
          new Error('inner-1 alice.secret@example.com', {
            cause: new Error('deep-cause bob.secret@example.org'),
          }),
          new AggregateError(
            [new Error('nested-agg carol.secret@example.net')],
            'inner-agg dave.secret@example.jp',
          ),
        ],
        'outer-agg erin.secret@example.com',
      );

      const out = captureLine((l) => l.error({ err: aggWithCause }, 'failed'));
      const serialized = JSON.stringify(out);

      for (const raw of [
        'alice.secret@example.com',
        'bob.secret@example.org',
        'carol.secret@example.net',
        'dave.secret@example.jp',
        'erin.secret@example.com',
      ]) {
        expect(serialized).not.toContain(raw);
      }
      expect(serialized).toContain('al***@example.com');
      expect(serialized).toContain('bo***@example.org');
      expect(serialized).toContain('ca***@example.net');
      expect(serialized).toContain('da***@example.jp');
      expect(serialized).toContain('er***@example.com');
    });

    it('Error の cause に AggregateError があっても生のアドレスを残さない', () => {
      const inner = new AggregateError(
        [new Error('inner-1 alice.secret@example.com')],
        'inner-agg bob.secret@example.org',
      );
      const outer = new Error('outer carol.secret@example.net', { cause: inner });

      const out = captureLine((l) => l.error({ err: outer }, 'failed'));
      const serialized = JSON.stringify(out);

      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).not.toContain('bob.secret@example.org');
      expect(serialized).not.toContain('carol.secret@example.net');
      expect(serialized).toContain('bo***@example.org');
      expect(serialized).toContain('ca***@example.net');
    });

    it('Error.name に含まれるメールアドレスも伏せる', () => {
      const err = new Error('boom');
      err.name = 'AuthError(alice.secret@example.com)';
      const out = captureLine((l) => l.error({ err }, 'failed'));
      const serialized = JSON.stringify(out);

      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).toContain('al***@example.com');
    });

    it('Error の cause が循環していても落ちずに両方伏せる', () => {
      const e1 = new Error('first alice.secret@example.com');
      const e2 = new Error('second bob.secret@example.org', { cause: e1 });
      (e1 as Error & { cause?: unknown }).cause = e2;

      const out = captureLine((l) => l.error({ err: e1 }, 'failed'));
      const serialized = JSON.stringify(out);

      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).not.toContain('bob.secret@example.org');
      expect(serialized).toContain('al***@example.com');
    });

    it('循環配列でも落ちずに伏せる', () => {
      const arr: unknown[] = ['alice.secret@example.com'];
      arr.push(arr);
      const out = captureLine((l) => l.error({ error: arr }, 'failed'));

      expect(out.error).toEqual(['al***@example.com', '[Circular]']);
    });

    it('深い入れ子（50段）の末端にあるメールアドレスも伏せる', () => {
      let current: Record<string, unknown> = { email: 'alice.secret@example.com' };
      for (let i = 0; i < 50; i++) {
        current = { nested: current };
      }

      const out = captureLine((l) => l.error({ error: current }, 'failed'));
      const serialized = JSON.stringify(out);

      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).toContain('al***@example.com');
    });

    it('URL オブジェクトのクエリに含まれるメールアドレスを伏せる', () => {
      const out = captureLine((l) =>
        l.error(
          { error: { url: new URL('https://example.com/verify?email=alice.secret@example.com') } },
          'failed',
        ),
      );
      const serialized = JSON.stringify(out);

      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).toContain('al***@example.com');
    });

    it('redact 対象の password と共存しても両方伏せられる', () => {
      const out = captureLine((l) =>
        l.error(
          {
            error: {
              password: 'dummy-not-a-real-secret',
              detail: 'failed for alice.secret@example.com',
            },
          },
          'failed',
        ),
      );

      expect(out.error).toEqual({
        password: '[REDACTED]',
        detail: 'failed for al***@example.com',
      });
    });
  });

  describe('特殊なオブジェクト（null プロトタイプ・getter 例外・toJSON・凍結）', () => {
    it('プロトタイプのないオブジェクト（Object.create(null)）でも落ちずに伏せる', () => {
      const inner = Object.assign(Object.create(null), { detail: 'bob.secret@example.org' });
      const obj = Object.assign(Object.create(null), {
        email: 'alice.secret@example.com',
        inner,
      });

      const out = captureLine((l) => l.error({ error: obj }, 'failed'));
      const serialized = JSON.stringify(out);

      expect(out.error).toEqual({
        email: 'al***@example.com',
        inner: { detail: 'bo***@example.org' },
      });
      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).not.toContain('bob.secret@example.org');
    });

    it('getter が例外を投げるオブジェクトを渡してもログ出力自体がクラッシュしない', () => {
      const obj = {
        detail: 'alice.secret@example.com',
        get broken() {
          throw new Error('getter exploded for bob.secret@example.org');
        },
      };

      const out = captureLine((l) => l.error({ error: obj }, 'failed'));
      const serialized = JSON.stringify(out);

      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).not.toContain('bob.secret@example.org');
    });

    it('toJSON が this を返すオブジェクトでも無限再帰せず伏せる', () => {
      const obj = {
        detail: 'alice.secret@example.com',
        toJSON() {
          return this;
        },
      };

      const out = captureLine((l) => l.error({ error: obj }, 'failed'));
      const serialized = JSON.stringify(out);

      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).toContain('al***@example.com');
    });

    it('toJSON が自身を含む新しいオブジェクトを返しても無限再帰せず伏せる', () => {
      const obj = {
        detail: 'alice.secret@example.com',
        toJSON() {
          return { self: this, info: this.detail };
        },
      };

      const out = captureLine((l) => l.error({ error: obj }, 'failed'));
      const serialized = JSON.stringify(out);

      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).toContain('al***@example.com');
    });

    it('toJSON が例外を投げてもログ出力自体がクラッシュしない', () => {
      const obj = {
        detail: 'alice.secret@example.com',
        toJSON() {
          throw new Error('toJSON exploded for bob.secret@example.org');
        },
      };

      const out = captureLine((l) => l.error({ error: obj }, 'failed'));
      const serialized = JSON.stringify(out);

      expect(serialized).not.toContain('alice.secret@example.com');
      expect(serialized).not.toContain('bob.secret@example.org');
    });

    it('Object.freeze されたオブジェクトでもエラーにならず伏せる', () => {
      const frozen = Object.freeze({
        detail: 'alice.secret@example.com',
        nested: Object.freeze(['bob.secret@example.org']),
      });

      const out = captureLine((l) => l.error({ error: frozen }, 'failed'));

      expect(out.error).toEqual({
        detail: 'al***@example.com',
        nested: ['bo***@example.org'],
      });
    });

    it('非 Error のプリミティブ（undefined / null / number / boolean）を渡しても落ちない', () => {
      for (const value of [undefined, null, 0, 42, false, true]) {
        const out = captureLine((l) => l.error({ error: value }, 'failed'));
        expect(out.level).toBe('error');
      }
    });
  });

  describe('長い入力・処理時間', () => {
    it('アポストロフィ連続＋@ の長い文字列でも時間内に出力でき、末尾のアドレスも伏せる', {
      timeout: 2000,
    }, () => {
      const input = `${"'".repeat(100_000)}@ ${'a'.repeat(100_000)} alice.secret@example.com`;
      const out = captureLine((l) => l.error({ error: input }, 'failed'));
      const text = out.error as string;

      expect(text).toContain('al***@example.com');
      expect(text).not.toContain('alice.secret@example.com');
    });

    it('ドット区切りの長いドメイン風文字列でも時間内に出力できる', { timeout: 2000 }, () => {
      const input = `a@${'b.'.repeat(50_000)}1 alice.secret@example.com`;
      const out = captureLine((l) => l.error({ error: input }, 'failed'));
      const text = out.error as string;

      expect(text).toContain('al***@example.com');
      expect(text).not.toContain('alice.secret@example.com');
    });
  });

  // 実装者（Claude）が、反証テストの失敗を直したあとに足した describe（上の describe は別エージェントが書いた）。
  // 直しで増えた分岐（#547）。期待値の出どころは observability.md の「ログの中のメールアドレス」
  describe('直列化できない値と引用符つきアドレスの扱い', () => {
    it('引用符つきのローカル部は、先頭2文字 + *** + ドメインに伏せる', () => {
      const out = captureLine((l) =>
        l.error({ err: new Error('to "alice secret"@example.com now') }, 'failed'),
      );

      expect((out.err as { message: string }).message).toBe('to "a***@example.com now');
    });

    it('引用符だけの JSON や、引用符の中に @ があるものは変えない', () => {
      const text = '{"a":"b","c":"d"} and "x@y"';
      const out = captureLine((l) => l.error({ error: text }, 'failed'));

      expect(out.error).toBe(text);
    });

    // 引用符の中に @ があるものは対象外（observability.md）。対象にすると maskEmail が @ で分けてドメインを落とす
    it('引用符の中に @ があるローカル部は、アドレスの一部を切り取らず、そのまま残す', () => {
      const text = 'to "a@b"@example.com now';
      const out = captureLine((l) => l.error({ error: text }, 'failed'));

      expect(out.error).toBe(text);
    });

    it('引用符が大量に続く長い文字列でも時間内に出力でき、末尾のアドレスも伏せる', {
      timeout: 2000,
    }, () => {
      const input = `${'"a'.repeat(100_000)} alice.secret@example.com`;
      const out = captureLine((l) => l.error({ error: input }, 'failed'));

      expect(out.error as string).toContain('al***@example.com');
      expect(out.error as string).not.toContain('alice.secret@example.com');
    });

    it('getter が例外を投げた値だけを [Unserializable] にし、ほかの項目は伏せて残す', () => {
      const broken = {
        get boom(): string {
          throw new Error('getter exploded for bob.secret@example.org');
        },
      };
      const out = captureLine((l) =>
        l.error({ error: { ok: 'alice.secret@example.com', broken } }, 'failed'),
      );

      expect(out.error).toEqual({ ok: 'al***@example.com', broken: '[Unserializable]' });
    });

    it('toJSON が例外を投げた値を2か所で共有しても、2回とも [Unserializable] で [Circular] にならない', () => {
      const broken = {
        toJSON(): never {
          throw new Error('toJSON exploded');
        },
      };
      const out = captureLine((l) => l.error({ error: { a: broken, b: broken } }, 'failed'));

      expect(out.error).toEqual({ a: '[Unserializable]', b: '[Unserializable]' });
    });

    it('toJSON が this を返すときは、自身の項目を出す（JSON.stringify と同じ）', () => {
      const obj = {
        detail: 'alice.secret@example.com',
        toJSON() {
          return this;
        },
      };
      const out = captureLine((l) => l.error({ error: obj }, 'failed'));

      expect(out.error).toEqual({ detail: 'al***@example.com' });
    });

    it('toJSON が自身を含む値を返したときは、自身を [Circular] にする', () => {
      const obj = {
        detail: 'alice.secret@example.com',
        toJSON() {
          return { self: this, info: this.detail };
        },
      };
      const out = captureLine((l) => l.error({ error: obj }, 'failed'));

      expect(out.error).toEqual({ self: '[Circular]', info: 'al***@example.com' });
    });

    // observability.md: 直列化できない値は [Unserializable] にし、ログの出力で例外を出さない。
    // pino.stdSerializers.err が項目を読む段階でも投げるので、Error に似た値の getter も確かめる
    it.each([
      [
        'err に渡した Error の列挙できる getter',
        'err',
        () =>
          Object.defineProperty(new Error('q'), 'bad', {
            enumerable: true,
            get(): never {
              throw new Error('getter exploded for bob.secret@example.org');
            },
          }),
      ],
      [
        'error に渡した message を持つオブジェクトの getter',
        'error',
        () => ({
          message: 'q',
          get bad(): never {
            throw new Error('getter exploded for bob.secret@example.org');
          },
        }),
      ],
    ])('%sが例外を投げても、ログの出力は落ちず [Unserializable] になる', (_case, key, build) => {
      const out = captureLine((l) => l.error({ [key]: build() }, 'failed'));

      expect(out[key]).toBe('[Unserializable]');
      expect(JSON.stringify(out)).not.toContain('bob.secret');
    });
  });
});
