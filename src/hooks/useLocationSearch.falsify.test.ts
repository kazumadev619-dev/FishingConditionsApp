// 反証テスト（実装者とは別のモデルのエージェント Antigravity が提案。仕様: docs/reference/api-error-handling.md「上流の応答が不正なとき」）
import { describe, expect, it } from 'vitest';
import { searchErrorMessage } from './useLocationSearch';

const limited = (fields: Record<string, unknown>, status = 502) =>
  Response.json({ code: 'RATE_LIMITED', ...fields }, { status });

describe('反証: 想定外の応答でも、検索の失敗の文言を決められる', () => {
  it('401 は、本文が RATE_LIMITED でも「ログインが必要です」を優先する', async () => {
    const response = limited({ error: '回数の上限の案内' }, 401);

    await expect(searchErrorMessage(response)).resolves.toBe('ログインが必要です');
  });

  it.each([
    ['JSON が null', new Response('null', { status: 502 })],
    ['RATE_LIMITED で error が欠損', limited({})],
    ['RATE_LIMITED で error が null', limited({ error: null })],
    ['RATE_LIMITED で error が空文字', limited({ error: '' })],
    ['RATE_LIMITED で error が空白のみ', limited({ error: '   ' })],
    ['RATE_LIMITED で error が数値', limited({ error: 429 })],
    ['RATE_LIMITED で error がオブジェクト', limited({ error: { message: 'limit' } })],
    ['RATE_LIMITED で error が配列', limited({ error: ['limit'] })],
  ])('%s のときは「検索に失敗しました」にする', async (_label, response) => {
    await expect(searchErrorMessage(response)).resolves.toBe('検索に失敗しました');
  });
});
