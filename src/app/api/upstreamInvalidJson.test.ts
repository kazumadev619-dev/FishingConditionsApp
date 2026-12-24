import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as tide } from './conditions/tide/route';
import { GET as locationSearch } from './locations/search/route';
import { GET as scores } from './scores/route';
import { GET as weather } from './weather/route';

// 上流を呼ぶサービスと ApiClient は実物を使い、fetch だけを差し替える。
// ApiClient は import の時点でキーを読むので、先にダミーを入れる。
vi.hoisted(() => {
  vi.stubEnv('OPENWEATHERMAP_API_KEY', 'dummy');
  vi.stubEnv('GOOGLE_MAPS_API_KEY', 'dummy');
});
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/cache/client', () => ({
  cache: { get: vi.fn(async () => ({ hit: false })), set: vi.fn(async () => {}) },
}));
vi.mock('@/lib/rateLimit', () => ({
  isRateLimited: async () => false,
  withUserRateLimit: (_name: string, handler: (userId: string) => unknown) => handler('user-1'),
}));

afterEach(() => vi.unstubAllGlobals());

// 根拠: issue #551、docs/reference/api-error-handling.md「上流の応答が不正なとき」の表
describe('上流が 200 で壊れた JSON を返すと、各ルートは 502 を返す（#551）', () => {
  it.each([
    ['/api/weather', weather, '/api/weather?lat=35.6&lon=139.7'],
    ['/api/conditions/tide', tide, '/api/conditions/tide?prefectureCode=13&portCode=2'],
    [
      '/api/scores',
      scores,
      '/api/scores?lat=35.6&lon=139.7&prefectureCode=13&portCode=2&date=2026-11-01',
    ],
    ['/api/locations/search', locationSearch, '/api/locations/search?q=tokyo'],
  ] as const)('%s', async (_name, GET, url) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<!DOCTYPE html>', { status: 200 })),
    );

    const response = await GET(new NextRequest(`https://app.test${url}`));

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'SERVER_ERROR' });
  });
});
