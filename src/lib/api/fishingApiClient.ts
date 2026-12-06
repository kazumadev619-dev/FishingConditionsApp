/**
 * Fishing-api（Go）を呼ぶ型付きクライアント（#495）。
 * 型は openapi/fishing-api.yaml から生成する（docs/guides/fishing-api-types.md）。
 * 中継の呼び出しは fishingApiRelay.ts を通す（内部トークン、期限、失敗の変換）。
 */
import createClient, { type ClientOptions } from 'openapi-fetch';
import type { paths } from './fishing-api.gen';

export function createFishingApiClient(options?: Omit<ClientOptions, 'baseUrl'>) {
  const baseUrl = process.env.FISHING_API_BASE_URL;
  if (!baseUrl) {
    throw new Error('FISHING_API_BASE_URL is not configured');
  }
  return createClient<paths>({ ...options, baseUrl });
}
