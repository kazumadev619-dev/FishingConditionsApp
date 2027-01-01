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
import {
  type DashboardSearchParams,
  DEFAULT_LOCATION,
  type LocationData,
  resolveLocation,
} from './resolveLocation';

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

/** 場所を読めたときの結果。読めなければ落とす */
async function resolvePlace(params: DashboardSearchParams): Promise<LocationData> {
  const location = await resolveLocation(params);
  if (typeof location === 'string') throw new Error(`場所を読めなかった: ${location}`);
  return location;
}

type NearestPort = Awaited<ReturnType<typeof findNearestPort>>;

beforeEach(() => {
  // clearAllMocks は Once の使い残しを消さず、次のテストに移る。テストの順番は毎回変わる
  vi.resetAllMocks();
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

describe('resolveLocation（場所を選ばずに開いたとき）', () => {
  it('東京湾（芝浦）を返す（ADR-015 の4節）', async () => {
    expect(await resolveLocation({})).toEqual(DEFAULT_LOCATION);
    expect(DEFAULT_LOCATION).toMatchObject({
      name: '東京湾（芝浦）',
      prefectureCode: '13',
      portCode: '2',
    });
  });
});

describe('resolveLocation（?portId=）', () => {
  it('同じ座標の locations が既にあれば、その id を返す', async () => {
    // #78: id を返さないと、クライアントは「お気に入り未登録」と判断して
    // POST /api/favorites を投げ、user_favorites の unique 制約で 409 になる
    givenById(prismaMock.ports.findUnique, TSUKIJI_PORT);
    givenLocations(TSUKIJI_LOCATION);

    const location = await resolvePlace({ portId: PORT_ID });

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

  it('港が見つからなければ、読めなかったことを返す（ADR-015 の4節）', async () => {
    expect(await resolveLocation({ portId: UNKNOWN_ID })).toBe('unreadable');
  });

  it.each([
    ['緯度と経度', { latitude: null, longitude: null }],
    ['緯度だけ', { latitude: null }],
    ['経度だけ', { longitude: null }],
  ])('港に座標が無ければ（%s）、読めなかったことを返す（ADR-015 の4節）', async (_, missing) => {
    givenById(prismaMock.ports.findUnique, { ...TSUKIJI_PORT, ...missing });

    expect(await resolveLocation({ portId: PORT_ID })).toBe('unreadable');
  });

  // 座標が無い港は null で入る（prisma/schema.prisma）。0 は有効な座標
  it.each([{ latitude: 0 }, { longitude: 0 }])(
    '港の座標の 0 は座標として読む（%o）',
    async (zero) => {
      givenById(prismaMock.ports.findUnique, { ...TSUKIJI_PORT, ...zero });

      expect(await resolveLocation({ portId: PORT_ID })).toMatchObject({ name: '築地', ...zero });
    },
  );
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

  it('上限を超えたら最寄り港を探さず、上限に届いたことを返す（ADR-015 の4節）', async () => {
    vi.mocked(isUserRateLimited).mockResolvedValueOnce(true);

    const location = await resolveLocation({ lat: '35.6667', lng: '139.767' });

    expect(location).toBe('rate-limited');
    expect(findNearestPort).not.toHaveBeenCalled();
  });

  it('不正な座標は回数に数えない', async () => {
    await resolveLocation({ lat: '999', lng: '139.767' });

    expect(isUserRateLimited).not.toHaveBeenCalled();
  });

  it.each([
    ['緯度が -90 より小さい', { lat: '-90.1', lng: '139.767' }],
    ['緯度が 90 より大きい', { lat: '90.1', lng: '139.767' }],
    ['経度が -180 より小さい', { lat: '35.6667', lng: '-180.1' }],
    ['経度が 180 より大きい', { lat: '35.6667', lng: '180.1' }],
    ['数でない', { lat: 'abc', lng: '139.767' }],
    // 前の部分だけを読むと、違う地点になる
    ['数のあとに文字', { lat: '35abc', lng: '139.767' }],
    ['小数点がカンマ', { lat: '35,68', lng: '139.767' }],
    ['lng の数のあとに文字', { lat: '35.6667', lng: '139abc' }],
    // 0 と読むと、違う地点になる
    ['lat が空', { lat: '', lng: '139.767' }],
    ['lng が空白だけ', { lat: '35.6667', lng: ' ' }],
    // 十進数だけを読む
    ['16進数', { lat: '0x10', lng: '139.767' }],
    ['2進数', { lat: '0b10', lng: '139.767' }],
    ['8進数', { lat: '0o10', lng: '139.767' }],
    ['指数', { lat: '1e2', lng: '139.767' }],
    ['指数（範囲の中）', { lat: '35.6667', lng: '1e2' }],
    ['Infinity', { lat: 'Infinity', lng: '139.767' }],
    ['lat だけ', { lat: '35.6667' }],
    ['lng だけ', { lng: '139.767' }],
    ['lat が2回', { lat: ['35.6667', '35.3005'], lng: '139.767' }],
  ])(
    '座標の形が違えば（%s）、warn を残して読めなかったことを返す（ADR-015 の4節）',
    async (_, params) => {
      expect(await resolveLocation(params)).toBe('unreadable');
      expect(findNearestPort).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['0', { lat: '0', lng: '0' }, { latitude: 0, longitude: 0 }],
    ['下の端', { lat: '-90', lng: '-180' }, { latitude: -90, longitude: -180 }],
    ['上の端', { lat: '90', lng: '180' }, { latitude: 90, longitude: 180 }],
    // URL の「+35」は、空白になって届く
    ['前後が空白', { lat: ' 35.5', lng: '139.5 ' }, { latitude: 35.5, longitude: 139.5 }],
    ['符号と小数点', { lat: '+.5', lng: '-5.' }, { latitude: 0.5, longitude: -5 }],
  ])('十進数の座標を読む（%s）', async (_, params, expected) => {
    vi.mocked(findNearestPort).mockResolvedValue(ENOSHIMA_PORT as unknown as NearestPort);

    expect(await resolveLocation(params)).toMatchObject({ ...expected, portCode: '19' });
  });

  it.each([
    ['無い', undefined],
    ['空', ''],
    ['2回ある', ['江ノ島', '築地']],
  ])('name が%s URL は、座標を名前にする', async (_, name) => {
    const location = await resolvePlace({ lat: '35.6667', lng: '139.767', name });

    expect(location.name).toBe('指定地点 (35.6667, 139.7670)');
    expect(location.source?.coordinates?.name).toBe('指定地点 (35.6667, 139.7670)');
  });

  it('近い港が無ければ、読めなかったことを返す（ADR-015 の4節）', async () => {
    expect(await resolveLocation({ lat: '20', lng: '150' })).toBe('unreadable');
  });
});

describe('resolveLocation（?locationId=）', () => {
  it('上限を超えたら地点も最寄り港も引かず、上限に届いたことを返す（ADR-015 の4節）', async () => {
    vi.mocked(isUserRateLimited).mockResolvedValueOnce(true);
    prismaMock.locations.findUnique.mockResolvedValue({ ...TSUKIJI_LOCATION, port: null });

    const location = await resolveLocation({ locationId: LOCATION_ID });

    expect(location).toBe('rate-limited');
    expect(isUserRateLimited).toHaveBeenCalledWith('dashboard-location-id');
    expect(prismaMock.locations.findUnique).not.toHaveBeenCalled();
    expect(findNearestPort).not.toHaveBeenCalled();
  });

  it('地点が見つからなければ、読めなかったことを返す（ADR-015 の4節）', async () => {
    expect(await resolveLocation({ locationId: UNKNOWN_ID })).toBe('unreadable');
  });

  it('港を持たない行の近くに港が無ければ、読めなかったことを返す（ADR-015 の4節）', async () => {
    givenById(prismaMock.locations.findUnique, {
      ...TSUKIJI_LOCATION,
      latitude: 20,
      longitude: 150,
    });

    expect(await resolveLocation({ locationId: LOCATION_ID })).toBe('unreadable');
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

    const location = await resolvePlace({ locationId: LOCATION_ID });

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

// 優先順位は locationId > portId > 座標。上の指定を読めなくても、下の指定の結果は出さない（ADR-015 の4節）
describe('resolveLocation（読めない指定と、読める下の順位の指定が同時に来たとき）', () => {
  const bug = new Error('bug');

  it.each([
    { label: 'UUID でない locationId', params: { locationId: 'not-a-uuid' } },
    { label: '無い locationId', params: { locationId: UNKNOWN_ID } },
    {
      label: '想定外の失敗をした locationId',
      params: { locationId: LOCATION_ID },
      given: () => prismaMock.locations.findUnique.mockRejectedValue(bug),
    },
    {
      label: '回数の上限に届いた locationId',
      params: { locationId: LOCATION_ID },
      given: () => vi.mocked(isUserRateLimited).mockResolvedValueOnce(true),
      failure: 'rate-limited',
    },
    { label: 'UUID でない portId', params: { portId: 'not-a-uuid' } },
    { label: '無い portId', params: { portId: UNKNOWN_ID } },
    {
      label: '座標の無い portId',
      params: {},
      given: () => givenById(prismaMock.ports.findUnique, { ...TSUKIJI_PORT, latitude: null }),
    },
    {
      label: '想定外の失敗をした portId',
      params: {},
      given: () => prismaMock.ports.findUnique.mockRejectedValue(bug),
    },
  ])(
    '$label なら、下の順位に進まず、お気に入りの ID も引かない',
    async ({ params, given, failure = 'unreadable' }) => {
      givenById(prismaMock.ports.findUnique, TSUKIJI_PORT);
      given?.();

      const location = await resolveLocation({
        portId: PORT_ID,
        lat: '35.3005',
        lng: '139.4803',
        ...params,
      });

      expect(location).toBe(failure);
      // 回数の例外（testing-policy 5節）: 出さない結果のために DB を引かない
      expect(prismaMock.locations.findFirst).not.toHaveBeenCalled();
    },
  );
});

// 「場所を読めない」失敗ではない。dashboard/error.tsx に任せる（docs/reference/api-error-handling.md）
describe('resolveLocation（回数の確認が失敗したとき）', () => {
  it.each([
    ['locationId', { locationId: LOCATION_ID }],
    ['座標', { lat: '35.6667', lng: '139.767' }],
  ])('%s の回数の確認で起きた例外は、そのまま投げる', async (_, params) => {
    const authError = new Error('auth failed');
    vi.mocked(isUserRateLimited).mockRejectedValueOnce(authError);

    await expect(resolveLocation(params)).rejects.toBe(authError);
  });
});

// 仕様（#482 の3、docs/reference/api-error-handling.md の DB を使う入口 10）
describe('resolveLocation（DB 障害時）', () => {
  const dbDown = new Prisma.PrismaClientKnownRequestError('unreachable', {
    code: 'P1001',
    clientVersion: 'test',
  });
  const coordinates = { lat: '35.6667', lng: '139.767' };

  // 地点の解決で DB を引く所を全部並べる。DB 障害は、読めなかったことにせず、呼び出し元へ投げる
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

  it.each(lookups)('%s が DB 障害なら、そのまま投げる', async (_label, params, lookup) => {
    lookup.mockRejectedValueOnce(dbDown);

    await expect(resolveLocation(params)).rejects.toBe(dbDown);
  });

  it.each(lookups)(
    '%s が DB 障害でない失敗なら、読めなかったことを返し、error を残す（ADR-015 の4節）',
    async (_label, params, lookup) => {
      lookup.mockRejectedValueOnce(new Error('bug'));

      await expect(resolveLocation(params)).resolves.toBe('unreadable');
      expect(logger.error).toHaveBeenCalled();
    },
  );

  it('id の引き当てだけが DB 障害なら、id 無しで地点を返し、DB_ERROR を残す', async () => {
    givenById(prismaMock.ports.findUnique, TSUKIJI_PORT);
    prismaMock.locations.findFirst.mockRejectedValue(dbDown);

    const location = await resolvePlace({ portId: PORT_ID });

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

    const location = await resolvePlace({ portId: PORT_ID });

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
    ['2回ある locationId', { locationId: [LOCATION_ID, UNKNOWN_ID] }],
    ['2回ある portId', { portId: [PORT_ID, UNKNOWN_ID] }],
  ])(
    '%s が1つの UUID でなければ DB に問い合わせず、warn を残して読めなかったことを返す',
    async (_, params) => {
      const location = await resolveLocation(params);

      expect(location).toBe('unreadable');
      expect(prismaMock.locations.findUnique).not.toHaveBeenCalled();
      expect(prismaMock.ports.findUnique).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    },
  );
});
