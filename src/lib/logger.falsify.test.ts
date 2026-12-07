// 反証テスト。実装者とは別のエージェント（antigravity gemini-4-neon-high）が、
// issue #547 と docs/reference/observability.md の仕様から破りにいく入力を先に設計し、
// 実装を確認して狙いを足して作成した（PR #560、testing-policy 7節）。
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { loggerOptions } from './logger';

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

function captureLine(log: (l: pino.Logger) => void): Record<string, unknown> {
  const lines = captureLines(log);
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] as string);
}

// 守る状態（issue #547・docs/reference/observability.md「ログの中のメールアドレス」）:
// - err・error キーに渡した値と、メッセージ（msg）の中のメールアドレスは、
//   先頭2文字 + *** + ドメイン（al***@example.com）の形に伏せて出し、生のアドレスを残さない。
// - 例外の message・stack・cause・追加の項目と、Error でない値の入れ子まで対象にする。
// - ほかのキーの値も伏せる（#561）。対象外: オブジェクトのキー名、URL エンコード（%40）、英数字以外の文字を含むドメイン。
describe('反証: logger の例外出力と msg のメールアドレス伏せ（#547）', () => {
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
