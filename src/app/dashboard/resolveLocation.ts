import { isDatabaseUnavailableError, logDatabaseError } from '@/lib/apiErrorUtils';
import { findLocationByCoordinates } from '@/lib/locationIdentity';
import { logger } from '@/lib/logger';
import { findNearestPort } from '@/lib/portMappingService';
import prisma from '@/lib/prisma';
import { isUserRateLimited } from '@/lib/rateLimit';
import { isValidUUID } from '@/lib/validators';

const DEFAULT_PLACE = {
  name: '東京湾（芝浦）',
  latitude: 35.6419,
  longitude: 139.7483,
  prefectureCode: '13', // 東京都
  portCode: '2', // 芝浦港
};

export type LocationData = {
  id?: string;
  name: string;
  latitude: number;
  longitude: number;
  prefectureCode: string;
  portCode: string;
  source?: {
    type: 'port' | 'coordinates';
    portId?: string;
    coordinates?: { lat: number; lng: number; name: string };
  };
};

/**
 * 場所を選ばずに開いたときの地点。頼まれた場所を読めないときには使わない（ADR-015 の4節）。
 *
 * source を持たせないと、お気に入りボタンを押しても「何を登録すべきか」が
 * 分からず無反応になる（#78 と同じ原因）。
 */
export const DEFAULT_LOCATION: LocationData = {
  ...DEFAULT_PLACE,
  source: {
    type: 'coordinates',
    coordinates: {
      lat: DEFAULT_PLACE.latitude,
      lng: DEFAULT_PLACE.longitude,
      name: DEFAULT_PLACE.name,
    },
  },
};

/** 頼まれた場所を読めなかった理由。DB 障害はここに入れず、例外のまま投げる */
export type LocationFailure = 'rate-limited' | 'unreadable';

function isLocationFailure(result: LocationData | LocationFailure): result is LocationFailure {
  return typeof result === 'string';
}

// 同じ名前が2回ある URL では、値が配列で届く
type SearchParamValue = string | string[] | undefined;

export type DashboardSearchParams = {
  locationId?: SearchParamValue;
  portId?: SearchParamValue;
  lat?: SearchParamValue;
  lng?: SearchParamValue;
  name?: SearchParamValue;
};

/**
 * URLクエリパラメータから釣り場情報を解決する。
 * 優先順位: locationId > portId > lat&lng > デフォルト
 *
 * id の付与は resolveFromSearchParams ではなくここで一括して行う。
 * 解決パターンごとに書くと、新しいパターンを足したときに付け忘れて
 * 「登録済みなのにハートが灰色」が再発する（#78）。
 */
export async function resolveLocation(
  searchParams: DashboardSearchParams,
): Promise<LocationData | LocationFailure> {
  const location = await resolveFromSearchParams(searchParams);

  if (isLocationFailure(location) || location.id) {
    return location;
  }

  try {
    const existing = await findLocationByCoordinates(location.latitude, location.longitude);
    return existing ? { ...location, id: existing.id } : location;
  } catch (error) {
    // id が引けなくても画面は出す。地点は決まっていて、影響はお気に入りが
    // 未登録に見えることだけで、押せば API 側が正しく解決する
    if (!logDatabaseError(error, { endpoint: '/dashboard', name: location.name })) {
      logger.error({ err: error, name: location.name }, 'Error resolving existing location id');
    }
    return location;
  }
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

// 文字列の全体が十進数のときだけ読む。parseFloat は「35,68」を 35 と、Number は空を 0、「0x10」を 16 と読み、
// 違う地点になる。URL の「+35」は「 35」で届くので、前後の空白は許す
function parseCoordinate(value: SearchParamValue): number {
  return typeof value === 'string' && DECIMAL.test(value.trim()) ? Number(value) : Number.NaN;
}

// パターン0〜2は、読めなければ理由を返す。既定の地点に落とすと、頼んだ地点と違う
// スコアを黙って出すことになる。DB 障害だけは投げ直し、page.tsx が再試行の画面にする（#482、#583）
async function resolveFromSearchParams(
  searchParams: DashboardSearchParams,
): Promise<LocationData | LocationFailure> {
  // パターン0: locationId指定（お気に入りから遷移した場合など）
  if (searchParams.locationId) {
    // @db.Uuid の列に UUID でない値を渡すと DB が失敗して ERROR ログになる（#340）
    if (typeof searchParams.locationId !== 'string' || !isValidUUID(searchParams.locationId)) {
      logger.warn({ locationId: searchParams.locationId }, 'Invalid locationId');
      return 'unreadable';
    }
    // 座標の経路と同じく、回数を数える
    if (await isUserRateLimited('dashboard-location-id')) {
      logger.warn({ locationId: searchParams.locationId }, 'Location lookup rate limit exceeded');
      return 'rate-limited';
    }
    try {
      const location = await prisma.locations.findUnique({
        where: { id: searchParams.locationId },
        include: { port: true },
      });

      if (!location) {
        logger.warn({ locationId: searchParams.locationId }, 'Location not found');
        return 'unreadable';
      }

      // portがある場合はそれを使用、ない場合は最寄りを検索
      let prefectureCode: string;
      let portCode: string;

      if (location.port) {
        prefectureCode = location.port.prefecture_code;
        portCode = location.port.port_code;
      } else {
        const nearestPort = await findNearestPort(location.latitude, location.longitude);
        if (!nearestPort) {
          logger.warn({ locationId: searchParams.locationId }, 'No nearest port found');
          return 'unreadable';
        }
        prefectureCode = nearestPort.prefecture_code;
        portCode = nearestPort.port_code;
      }

      return {
        id: location.id,
        name: location.name,
        latitude: location.latitude,
        longitude: location.longitude,
        prefectureCode,
        portCode,
        source: {
          type: 'coordinates' as const,
          coordinates: {
            lat: location.latitude,
            lng: location.longitude,
            name: location.name,
          },
        },
      };
    } catch (error) {
      if (isDatabaseUnavailableError(error)) throw error;
      logger.error({ err: error, locationId: searchParams.locationId }, 'Error resolving location');
      return 'unreadable';
    }
  }

  // パターン1: portId指定
  if (searchParams.portId) {
    if (typeof searchParams.portId !== 'string' || !isValidUUID(searchParams.portId)) {
      logger.warn({ portId: searchParams.portId }, 'Invalid portId');
      return 'unreadable';
    }
    try {
      const port = await prisma.ports.findUnique({
        where: { id: searchParams.portId },
      });

      if (!port) {
        logger.warn({ portId: searchParams.portId }, 'Port not found');
        return 'unreadable';
      }

      if (port.latitude == null || port.longitude == null) {
        logger.warn({ portId: searchParams.portId }, 'Port has no coordinates');
        return 'unreadable';
      }

      return {
        name: port.name,
        latitude: port.latitude,
        longitude: port.longitude,
        prefectureCode: port.prefecture_code,
        portCode: port.port_code,
        source: {
          type: 'port' as const,
          portId: searchParams.portId,
        },
      };
    } catch (error) {
      if (isDatabaseUnavailableError(error)) throw error;
      logger.error({ err: error, portId: searchParams.portId }, 'Error resolving port');
      return 'unreadable';
    }
  }

  // パターン2: lat&lng指定。片方だけのときも、形の違う座標として扱う
  if (searchParams.lat || searchParams.lng) {
    const lat = parseCoordinate(searchParams.lat);
    const lng = parseCoordinate(searchParams.lng);

    // バリデーション
    if (
      Number.isNaN(lat) ||
      Number.isNaN(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      logger.warn({ lat: searchParams.lat, lng: searchParams.lng }, 'Invalid coordinates');
      return 'unreadable';
    }

    // 座標はいくらでも変えられて上流のキャッシュに当たらないので、回数を制限する
    if (await isUserRateLimited('dashboard-coordinates')) {
      logger.warn({ lat, lng }, 'Coordinate lookup rate limit exceeded');
      return 'rate-limited';
    }

    try {
      // 最寄り港を検索
      const nearestPort = await findNearestPort(lat, lng);
      if (nearestPort) {
        const locationName =
          typeof searchParams.name === 'string' && searchParams.name
            ? searchParams.name
            : `指定地点 (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
        return {
          name: locationName,
          latitude: lat,
          longitude: lng,
          prefectureCode: nearestPort.prefecture_code,
          portCode: nearestPort.port_code,
          source: {
            type: 'coordinates' as const,
            coordinates: { lat, lng, name: locationName },
          },
        };
      }

      logger.warn({ lat, lng }, 'No nearest port found for coordinates');
      return 'unreadable';
    } catch (error) {
      if (isDatabaseUnavailableError(error)) throw error;
      logger.error(
        { err: error, lat: searchParams.lat, lng: searchParams.lng },
        'Error resolving coordinates',
      );
      return 'unreadable';
    }
  }

  // パターン3: 場所を選ばずに開いた
  return DEFAULT_LOCATION;
}
