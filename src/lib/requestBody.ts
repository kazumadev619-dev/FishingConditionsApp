/**
 * 項目の少ない本文の上限（バイト）。お気に入りの登録、メール確認、Auth.js の POST が使う。
 *
 * 通常の本文の大きさに対して十分な値にする。メール確認は、token 64 文字と
 * 日本語のパスワード 128 文字で 1,232 バイト。お気に入りの登録は、地点名を上限（200 文字）まで
 * 日本語で埋めても 700 バイトに満たない。
 * Auth.js の POST は、Google ログインの開始が 99 バイト、ログアウトが 95 バイト（どちらも callbackUrl は
 * 固定）。パスワードのログインを直接送っても、最大の長さ（メール 255 文字、日本語のパスワード 128 文字、
 * 本番の絶対 URL の callbackUrl）で 1,561 バイト。
 * 項目の多い client-errors は、専用の上限（`CLIENT_ERROR_LIMITS.bodyBytes`）を使う。
 */
export const SMALL_BODY_LIMIT_BYTES = 4096;

/** 本文を上限まで読む。Content-Length は実際の大きさと違うことがあるので、読みながら数える。超えたら null */
export async function readBodyWithin(request: Request, maxBytes: number): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}
