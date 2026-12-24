import { describe, expect, it } from 'vitest';
import { searchErrorMessage } from './useLocationSearch';

// 根拠: docs/reference/api-error-handling.md「上流の応答が不正なとき」
describe('検索の失敗の文言', () => {
  it('RATE_LIMITED は、API が返した文言を出す', async () => {
    const response = Response.json(
      { error: '回数の上限の案内', code: 'RATE_LIMITED', retryable: false },
      { status: 502 },
    );

    await expect(searchErrorMessage(response)).resolves.toBe('回数の上限の案内');
  });

  it.each([
    ['401', Response.json({ error: 'Unauthorized' }, { status: 401 }), 'ログインが必要です'],
    [
      'ほかの上流の障害',
      Response.json({ error: '別の文言', code: 'SERVER_ERROR' }, { status: 502 }),
      '検索に失敗しました',
    ],
    [
      '利用者ごとの回数制限',
      Response.json({ error: 'Too many requests' }, { status: 429 }),
      '検索に失敗しました',
    ],
    ['JSON でない応答', new Response('<html>', { status: 502 }), '検索に失敗しました'],
  ])('%s は、これまでの文言のまま', async (_label, response, message) => {
    await expect(searchErrorMessage(response)).resolves.toBe(message);
  });
});
