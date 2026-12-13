/**
 * Fishing-api（Go）を呼ぶ型付きクライアント（#495）。
 * 型は openapi/fishing-api.yaml から生成する（docs/guides/fishing-api-types.md）。
 * 中継の呼び出しは fishingApiRelay.ts を通す（内部トークン、期限、失敗の変換）。
 */
import createClient, { type ClientOptions } from 'openapi-fetch';
import type { paths } from './fishing-api.gen';
import { FishingApiConfigError } from './types';

// openapi-fetch は値を加工せず、後ろにパスをつなぐ。URL.canParse が許す空白や改行、
// クエリ、フラグメントがあると壊れた URL になる。認証情報の入った URL は new Request() が
// 受け付けず、例外の文言に URL が載る
function isUsableBaseUrl(value: string): boolean {
  if (/[\s\p{Cc}?#]/u.test(value) || !URL.canParse(value)) return false;
  const { protocol, username, password } = new URL(value);
  return (protocol === 'http:' || protocol === 'https:') && !username && !password;
}

export function createFishingApiClient(options?: Omit<ClientOptions, 'baseUrl'>) {
  const baseUrl = process.env.FISHING_API_BASE_URL;
  if (!baseUrl) {
    throw new FishingApiConfigError('FISHING_API_BASE_URL is not configured');
  }
  // 値はログに出るので、文言に入れない
  if (!isUsableBaseUrl(baseUrl)) {
    throw new FishingApiConfigError('FISHING_API_BASE_URL is not a valid http(s) URL');
  }
  return createClient<paths>({ ...options, baseUrl });
}
