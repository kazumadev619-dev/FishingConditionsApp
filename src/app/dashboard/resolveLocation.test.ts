import { beforeEach, describe, expect, it, vi } from 'vitest';

// vi.mock はファイル先頭に巻き上げられるため、モック本体も vi.hoisted で作る
const prismaMock = vi.hoisted(() => ({
  locations: { findUnique: vi.fn(), findFirst: vi.fn() },
  ports: { findUnique: vi.fn() },
}));

vi.mock('@/lib/prisma', () => ({ default: prismaMock }));
vi.mock('@/lib/portMappingService', () => ({ findNearestPort: vi.fn() }));
vi.mock('@/lib/rateLimit', () => ({ isUserRateLimited: vi.fn(async () => false) }));
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { Prisma } from '@/generated/prisma/client';
import { logger } from '@/lib/logger';
import { findNearestPort } from '@/lib/portMappingService';
import { isUserRateLimited } from '@/lib/rateLimit';
import { DEFAULT_LOCATION, resolveLocation } from './resolveLocation';

const PORT_ID = '11111111-1111-4111-8111-111111111111';
const ENOSHIMA_PORT_ID = '44444444-4444-4444-8444-444444444444';
const LOCATION_ID = '22222222-2222-4222-8222-222222222222';
const UNKNOWN_ID = '33333333-3333-4333-8333-333333333333';

const TSUKIJI_PORT = {
  id: PORT_ID,
  name: '築地',
  prefecture_code: '13',
  port_code: '2',
  latitude: 35.6667,
  longitude: 139.767,
};

/** 既定地点（東京都 `13` / 芝浦港 `2`）と県コード・港コード・座標がすべて異なる港のスタブ */
const ENOSHIMA_PORT = {
  id: ENOSHIMA_PORT_ID,
  name: '江ノ島',
  prefecture_code: '14',
  port_code: '19',
  latitude: 35.3005,
  longitude: 139.4803,
};

/** 築地港と同じ座標で既に作られている locations 行（お気に入り登録済みの地点） */
const TSUKIJI_LOCATION = {
  id: LOCATION_ID,
  name: '築地',
  latitude: 35.6667,
  longitude: 139.767,
  port: null,
};

/** 渡した行のうち、where の座標と一致するものだけを返す（#365: where を無視すると取り違えを検知できない） */
function givenLocations(...rows: (typeof TSUKIJI_LOCATION)[]) {
  prismaMock.locations.findFirst.mockImplementation(
    async ({ where }: { where: { latitude: number; longitude: number } }) =>
      rows.find((r) => r.latitude === where.latitude && r.longitude === where.longitude) ?? null,
  );
}

/** where.id が行の id と一致するときだけ返す */
function givenById<T extends { id: string }>(findUnique: ReturnType<typeof vi.fn>, row: T) {
  findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    where.id === row.id ? row : null,
  );
}

type NearestPort = Awaited<ReturnType<typeof findNearestPort>>;

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.locations.findUnique.mockResolvedValue(null);
  givenLocations();
  // 港の座標を渡されたときだけ、その港を返す
  vi.mocked(findNearestPort).mockImplementation(
    async (lat, lng) =>
      ([TSUKIJI_PORT, ENOSHIMA_PORT].find((p) => p.latitude === lat && p.longitude === lng) ??
        null) as unknown as NearestPort,
  );
  prismaMock.ports.findUnique.mockResolvedValue(null);
});

describe('resolveLocation（?portId=）', () => {
  it('同じ座標の locations が既にあれば、その id を返す', async () => {
    // #78: id を返さないと、クライアントは「お気に入り未登録」と判断して
    // POST /api/favorites を投げ、user_favorites の unique 制約で 409 になる
    givenById(prismaMock.ports.findUnique, TSUKIJI_PORT);
    givenLocations(TSUKIJI_LOCATION);

    const location = await resolveLocation({ portId: PORT_ID });

    expect(location.id).toBe(LOCATION_ID);
    expect(location.name).toBe('築地');
    expect(location.latitude).toBe(35.6667);
    expect(location.longitude).toBe(139.767);
    expect(location.prefectureCode).toBe('13');
    expect(location.portCode).toBe('2');
    expect(location.source).toEqual({ type: 'port', portId: PORT_ID });
  });

  it('対応する locations がまだ無ければ id は付かず、港の座標と県・港コードを返す', async () => {
    givenById(prismaMock.ports.findUnique, ENOSHIMA_PORT);

    const location = await resolveLocation({ portId: ENOSHIMA_PORT_ID });

    expect(location).toEqual({
      name: '江ノ島',
      latitude: 35.3005,
      longitude: 139.4803,
      prefectureCode: '14',
      portCode: '19',
      source: { type: 'port', portId: ENOSHIMA_PORT_ID },
    });
  });

  it('港が見つからなければデフォルト地点を返す', async () => {
    const location = await resolveLocation({ portId: UNKNOWN_ID });

    expect(location).toEqual(DEFAULT_LOCATION);
  });
});

describe('resolveLocation（?lat=&lng=）', () => {
  it('最寄り港の県・港コードと、同じ座標の locations の id を返す', async () => {
    givenLocations({ ...TSUKIJI_LOCATION, name: '江ノ島', latitude: 35.3005, longitude: 139.4803 });

    const location = await resolveLocation({ lat: '35.3005', lng: '139.4803', name: '江ノ島' });

    expect(location).toEqual({
      id: LOCATION_ID,
      name: '江ノ島',
      latitude: 35.3005,
      longitude: 139.4803,
      prefectureCode: '14',
      portCode: '19',
      source: { type: 'coordinates', coordinates: { lat: 35.3005, lng: 139.4803, name: '江ノ島' } },
    });
  });

  it('上限を超えたら最寄り港を探さず、デフォルト地点に落とす', async () => {
    vi.mocked(isUserRateLimited).mockResolvedValueOnce(true);

    const location = await resolveLocation({ lat: '35.6667', lng: '139.767' });

    expect(location).toEqual(DEFAULT_LOCATION);
    expect(findNearestPort).not.toHaveBeenCalled();
  });

  it('不正な座標は回数に数えない', async () => {
    await resolveLocation({ lat: '999', lng: '139.767' });

    expect(isUserRateLimited).not.toHaveBeenCalled();
  });

  it('範囲外の座標はデフォルト地点を返す', async () => {
    const location = await resolveLocation({ lat: '999', lng: '139.767' });

    expect(location).toEqual(DEFAULT_LOCATION);
    expect(findNearestPort).not.toHaveBeenCalled();
  });
});

describe('resolveLocation（?locationId=）', () => {
  it('上限を超えたら地点も最寄り港も引かず、デフォルト地点に落とす', async () => {
    vi.mocked(isUserRateLimited).mockResolvedValueOnce(true);
    prismaMock.locations.findUnique.mockResolvedValue({ ...TSUKIJI_LOCATION, port: null });

    const location = await resolveLocation({ locationId: LOCATION_ID });

    expect(location).toEqual(DEFAULT_LOCATION);
    expect(isUserRateLimited).toHaveBeenCalledWith('dashboard-location-id');
    expect(prismaMock.locations.findUnique).not.toHaveBeenCalled();
    expect(findNearestPort).not.toHaveBeenCalled();
  });

  it('UUID でない locationId は回数に数えない', async () => {
    await resolveLocation({ locationId: 'not-a-uuid' });

    expect(isUserRateLimited).not.toHaveBeenCalled();
  });

  it('locations の id をそのまま返す', async () => {
    givenById(prismaMock.locations.findUnique, {
      ...TSUKIJI_LOCATION,
      port: TSUKIJI_PORT,
    });

    const location = await resolveLocation({ locationId: LOCATION_ID });

    expect(location.id).toBe(LOCATION_ID);
    expect(location.prefectureCode).toBe('13');
    expect(location.portCode).toBe('2');
  });

  it('港を持たない行は、行の座標の最寄り港の県・港コードを返す', async () => {
    givenById(prismaMock.locations.findUnique, {
      ...TSUKIJI_LOCATION,
      latitude: 35.3005,
      longitude: 139.4803,
    });

    const location = await resolveLocation({ locationId: LOCATION_ID });

    expect(location).toEqual({
      id: LOCATION_ID,
      name: '築地',
      latitude: 35.3005,
      longitude: 139.4803,
      prefectureCode: '14',
      portCode: '19',
      source: { type: 'coordinates', coordinates: { lat: 35.3005, lng: 139.4803, name: '築地' } },
    });
  });
});

// 仕様（#482 の3、docs/reference/api-error-handling.md の DB を使う入口 10）
describe('resolveLocation（DB 障害時）', () => {
  const dbDown = new Prisma.PrismaClientKnownRequestError('unreachable', {
    code: 'P1001',
    clientVersion: 'test',
  });
  const coordinates = { lat: '35.6667', lng: '139.767' };

  // 地点の解決で DB を引く所を全部並べる。既定地点に落とさず、呼び出し元へ投げる
  const lookups = [
    ['locationId の照会', { locationId: LOCATION_ID }, prismaMock.locations.findUnique],
    ['locationId の最寄り港検索', { locationId: LOCATION_ID }, vi.mocked(findNearestPort)],
    ['portId の照会', { portId: PORT_ID }, prismaMock.ports.findUnique],
    ['座標の最寄り港検索', coordinates, vi.mocked(findNearestPort)],
  ] as const;

  beforeEach(() => {
    // 港を持たない locations 行（最寄り港の検索まで進む）
    givenById(prismaMock.locations.findUnique, TSUKIJI_LOCATION);
  });

  it.each(lookups)('%s が DB 障害なら、既定地点にせず投げる', async (_label, params, lookup) => {
    lookup.mockRejectedValueOnce(dbDown);

    await expect(resolveLocation(params)).rejects.toBe(dbDown);
  });

  // DB 障害でない例外の扱いは変えない
  it.each(lookups)(
    '%s が DB 障害でない失敗なら、既定地点を返す',
    async (_label, params, lookup) => {
      lookup.mockRejectedValueOnce(new Error('bug'));

      await expect(resolveLocation(params)).resolves.toEqual(DEFAULT_LOCATION);
    },
  );

  it('id の引き当てだけが DB 障害なら、id 無しで地点を返し、DB_ERROR を残す', async () => {
    givenById(prismaMock.ports.findUnique, TSUKIJI_PORT);
    prismaMock.locations.findFirst.mockRejectedValue(dbDown);

    const location = await resolveLocation({ portId: PORT_ID });

    expect(location.id).toBeUndefined();
    expect(location.name).toBe('築地');
    // 回数の例外（testing-policy 5節）: 1回の障害につき error ログは 1 行（通知の対象になる）
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.error).mock.calls[0]?.[0]).toMatchObject({
      type: 'DB_ERROR',
      code: 'P1001',
      endpoint: '/dashboard',
    });
  });

  it('id の引き当ての DB 障害でない失敗は、DB_ERROR にせず error を残して続ける', async () => {
    givenById(prismaMock.ports.findUnique, TSUKIJI_PORT);
    prismaMock.locations.findFirst.mockRejectedValue(new Error('bug'));

    const location = await resolveLocation({ portId: PORT_ID });

    expect(location.name).toBe('築地');
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.error).mock.calls[0]?.[0]).not.toHaveProperty('type');
  });
});

describe('resolveLocation（UUID でない id）', () => {
  // #340: @db.Uuid 列に渡すと DB が失敗して ERROR ログが出る。URL を書き換えるだけで出せてしまう
  it.each([
    ['locationId', { locationId: 'not-a-uuid' }],
    ['portId', { portId: 'not-a-uuid' }],
  ])('%s が UUID でなければ DB に問い合わせず、warn でデフォルト地点を返す', async (_, params) => {
    const location = await resolveLocation(params);

    expect(location).toEqual(DEFAULT_LOCATION);
    expect(prismaMock.locations.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.ports.findUnique).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });
});
