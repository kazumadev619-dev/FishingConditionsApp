/**
 * Fishing-api（Go）を呼ぶ型付きクライアント（#495）。
 * 型は openapi/fishing-api.yaml から生成する（docs/guides/fishing-api-types.md）。
 * 呼び出し側は、Route Handler を中継に置き換えるときに足す（Fishing-api#27）。
 */
import createClient from 'openapi-fetch';
import type { paths } from './fishing-api.gen';

export function createFishingApiClient() {
  const baseUrl = process.env.FISHING_API_BASE_URL;
  if (!baseUrl) {
    throw new Error('FISHING_API_BASE_URL is not configured');
  }
  return createClient<paths>({ baseUrl });
}
