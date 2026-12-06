import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/rateLimit', () => ({
  withUserRateLimit: (_routeName: string, handler: (userId: string) => Promise<Response>) =>
    handler('user-1'),
}));
vi.mock('@/lib/openWeatherService', () => ({
  isWeatherApiConfigured: () => true,
  getCurrentWeather: async () => ({ data: {}, fromCache: false }),
  getForecast: async () => ({ data: {}, fromCache: false }),
}));

import { GET } from './route';

// 守る状態: 認証必須の API の応答は、どのキャッシュにも保存されない（#520）。
// 期待値: docs/reference/architecture.md「キャッシュの層」（`/api/weather` は `no-store`）。
describe('GET /api/weather の Cache-Control', () => {
  it.each(['current', 'forecast'])('type=%s の成功の応答は no-store', async (type) => {
    const res = await GET(
      new NextRequest(`http://localhost/api/weather?lat=35.6789&lon=139.7654&type=${type}`),
    );

    expect(res.status).toBe(200);
    expect((await res.json()).type).toBe(type);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});
