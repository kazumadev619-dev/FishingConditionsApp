import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFishingApiClient } from './fishingApiClient';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Go を呼ぶクライアントの baseUrl は FISHING_API_BASE_URL から読む（#495）', () => {
  // 2 通りにするのは、接続先を固定値にした実装が通らないようにするため
  it.each(['http://fishing-api.test:8080', 'https://go.example.test'])(
    '環境変数の URL（%s）へ要求を送る',
    async (baseUrl) => {
      const fetchMock = vi.fn<typeof fetch>(async () => Response.json({}));
      vi.stubGlobal('fetch', fetchMock);
      vi.stubEnv('FISHING_API_BASE_URL', baseUrl);

      await createFishingApiClient().GET('/api/weather', {
        params: { query: { lat: 35, lon: 139 } },
      });

      const request = fetchMock.mock.calls[0]?.[0] as Request;
      expect(request.url).toBe(`${baseUrl}/api/weather?lat=35&lon=139`);
    },
  );

  // 未設定のまま作ると、相対 URL の要求が送るときに初めて分かりにくく失敗する
  it('未設定なら、作る時点で変数名を示して失敗する', () => {
    vi.stubEnv('FISHING_API_BASE_URL', '');
    expect(() => createFishingApiClient()).toThrow('FISHING_API_BASE_URL');
  });
});
