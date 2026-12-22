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
