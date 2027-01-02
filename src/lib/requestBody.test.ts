import { describe, expect, it, vi } from 'vitest';
import { readBodyWithin } from './requestBody';

// 期待値: docs/reference/api-error-handling.md「エラーの分類と扱い」の本文の大きさ（届いたバイト数で数え、上限を超えたところで読むのをやめる）
describe('readBodyWithin', () => {
  it('上限を超えたところで読むのをやめ、残りを受け取らない', async () => {
    let sent = 0;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          sent += 1;
          if (sent > 20) controller.close();
          else controller.enqueue(new Uint8Array(10));
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    const request = new Request('https://app.test/', {
      method: 'POST',
      body,
      duplex: 'half',
    } as RequestInit);

    expect(await readBodyWithin(request, 25)).toBeNull();
    // 10 バイトずつ届くので、25 バイトを超える3つ目で止まる
    expect(sent).toBe(3);
    expect(cancel).toHaveBeenCalled();
  });

  it('本文が無ければ空文字を返す', async () => {
    expect(await readBodyWithin(new Request('https://app.test/', { method: 'POST' }), 25)).toBe('');
  });
});

// 反証テスト（実装者とは別のモデルのエージェントが提案。仕様: docs/reference/api-error-handling.md「エラーの分類と扱い」）
const streamOf = (chunks: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });

const postStream = (body: BodyInit, headers?: Record<string, string>) =>
  new Request('https://app.test/', {
    method: 'POST',
    headers,
    body,
    duplex: 'half',
  } as RequestInit);

describe('反証: readBodyWithin', () => {
  it('塊の境目で割れた日本語を元の文字に戻し、末尾の途切れたバイト列も落とさない', async () => {
    const encoded = new TextEncoder().encode('釣り場'); // 9 バイト
    // 「釣」(E9 87 A3) の 1 バイト目の直後で分割
    const split = streamOf([encoded.slice(0, 1), encoded.slice(1)]);
    expect(await readBodyWithin(postStream(split), 9)).toBe('釣り場');

    // 末尾の途切れたバイト列は U+FFFD になる（WHATWG Encoding。request.text() と同じ）
    const truncated = streamOf([new Uint8Array([0x61, 0xe3, 0x81])]);
    expect(await readBodyWithin(postStream(truncated), 10)).toBe('a\uFFFD');
  });

  it('複数の塊の合計が上限ちょうどなら、つないで返す', async () => {
    const enc = new TextEncoder();
    const exact = streamOf([enc.encode('abcd'), enc.encode('1234')]);
    expect(await readBodyWithin(postStream(exact), 8)).toBe('abcd1234');
  });

  it('Content-Length が実際より大きくても、届いたバイト数が上限以内なら本文を返す', async () => {
    const req = postStream('ok', { 'content-length': '99999' });

    expect(await readBodyWithin(req, 10)).toBe('ok');
  });
});
