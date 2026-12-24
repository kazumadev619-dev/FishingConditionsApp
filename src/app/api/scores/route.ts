/**
 * 釣りやすさスコア計算API
 * GET /api/scores?lat=35.6762&lon=139.6503&prefectureCode=13&portCode=2
 */

import { type NextRequest, NextResponse } from 'next/server';
import { ApiError, UnknownPortError } from '@/lib/api/types';
import { createApiErrorResponse } from '@/lib/apiErrorUtils';
import { createErrorResponse } from '@/lib/apiResponseHandler';
import { CACHE_PREFIX, CACHE_TTL } from '@/lib/cache/config';
import { generateCacheKey, type Jsonified, reviveDate, withCache } from '@/lib/cache/helpers';
import { logger } from '@/lib/logger';
import { getCurrentWeather, isWeatherApiConfigured } from '@/lib/openWeatherService';
import { withUserRateLimit } from '@/lib/rateLimit';
import { calculateFishingScore } from '@/lib/scoring';
import { withServerTiming } from '@/lib/serverTiming';
import { getTideData } from '@/lib/tideService';
import { getJapanDateTimeParts } from '@/lib/utils/dateUtils';
import {
  DATE_RANGE_DAYS,
  isDateWithinRange,
  isValidDateString,
  PORT_CODE_REGEX,
  PREFECTURE_CODE_REGEX,
  parseAndValidateCoordinates,
  roundCoordinate,
} from '@/lib/validators';
import type { ScoringResponse } from '@/types/scoring';

/**
 * キャッシュキー用の座標精度（小数2桁 = 約1km）。
 *
 * openWeatherService が天気をこの精度でキャッシュしており、スコアは
 * 天気と潮汐（都道府県・港・日付でキー化）の合成なので、それより細かく
 * キーを切っても中身が変わらない。生の座標のままキーにすると、ブラウザの
 * 位置情報がフル精度で来るため実質ほぼ全リクエストがミスし、TTL が
 * 機能しないまま外部 API を叩き続ける。
 */
const CACHE_KEY_COORDINATE_PRECISION = 2;

/** 今日のスコアのキャッシュを切る時間の幅（分）。CACHE_TTL.SCORE（30分）に揃える */
const SCORE_SLOT_MINUTES = 30;

/**
 * スコアの基準時刻と、キャッシュキーに足す時間枠を決める（#301）。
 *
 * - 今日（JST）: 現在時刻で計算する。画面（/ と /dashboard）と同じ値になる。
 *   時間帯スコアと潮汐タイミングは時刻で変わるので、キーに 30 分の枠を足す
 * - 今日より後: 時刻の指定が無いので、その日の代表値として JST 9:00
 *   （new Date('YYYY-MM-DD') は UTC 0 時）で計算する。キーは日付だけ
 */
function resolveScoreTime(dateStr: string, now: Date): { scoreTime: Date; slot?: string } {
  const today = getJapanDateTimeParts(now);
  if (dateStr !== today.date) {
    return { scoreTime: new Date(dateStr) };
  }
  const slotMinutes = Math.floor(today.minutes / SCORE_SLOT_MINUTES) * SCORE_SLOT_MINUTES;
  const pad = (n: number) => String(n).padStart(2, '0');
  return { scoreTime: now, slot: `${pad(today.hours)}:${pad(slotMinutes)}` };
}

/**
 * キャッシュヒット時に Date フィールドを Date インスタンスへ復元する（withCache の revive）。
 *
 * FishingScore.calculatedAt は Date 宣言だが、キャッシュは JSON で往復するため
 * 復元しないと ISO 文字列のまま返り、型が実態と食い違う。
 * この値は DashboardGrid が toLocaleString() で描画するため、
 * 復元を怠るとキャッシュヒット時だけ実行時に壊れる。
 */
function reviveScoringDates(data: Jsonified<ScoringResponse>): ScoringResponse {
  return {
    ...data,
    score: {
      ...data.score,
      calculatedAt: reviveDate(data.score.calculatedAt, 'score.calculatedAt'),
    },
  };
}

/**
 * スコア計算API
 */
export const GET = withServerTiming('scores', (request: NextRequest) =>
  withUserRateLimit('scores', () => handleGet(request)),
);

async function handleGet(request: NextRequest) {
  if (!isWeatherApiConfigured()) {
    logger.error('OPENWEATHERMAP_API_KEY is not configured');
    return createErrorResponse('Weather API is not configured', 503, 'API_NOT_CONFIGURED');
  }

  try {
    // クエリパラメータを取得
    const searchParams = request.nextUrl.searchParams;
    const lat = searchParams.get('lat');
    const lon = searchParams.get('lon');
    const prefectureCode = searchParams.get('prefectureCode');
    const portCode = searchParams.get('portCode');
    const now = new Date();
    const dateStr = searchParams.get('date') || getJapanDateTimeParts(now).date;
    const skipCache = searchParams.get('skipCache') === 'true';

    // バリデーション。
    // 検証していないパラメータをキャッシュキーに混ぜると、値を変えるだけで
    // 無制限に新しいキーを作れてしまう（Redis を埋めて実データを evict できる）。
    // 兄弟ルートの /api/conditions/tide と同じバリデータを使う。
    const coordinates = parseAndValidateCoordinates(lat, lon);
    if ('error' in coordinates) {
      return NextResponse.json({ error: coordinates.error }, { status: 400 });
    }
    const { lat: latitude, lon: longitude } = coordinates;

    if (!prefectureCode || !portCode) {
      return NextResponse.json(
        { error: 'Missing required parameters: prefectureCode, portCode' },
        { status: 400 },
      );
    }

    if (!PREFECTURE_CODE_REGEX.test(prefectureCode)) {
      return NextResponse.json({ error: 'Invalid prefectureCode format' }, { status: 400 });
    }

    if (!PORT_CODE_REGEX.test(portCode)) {
      return NextResponse.json({ error: 'Invalid portCode format' }, { status: 400 });
    }

    if (!isValidDateString(dateStr)) {
      return NextResponse.json(
        { error: 'Invalid date. Use an existing date in YYYY-MM-DD format' },
        { status: 400 },
      );
    }

    if (!isDateWithinRange(dateStr, now)) {
      return NextResponse.json(
        { error: `Invalid date. Must be from today to ${DATE_RANGE_DAYS} days ahead (JST)` },
        { status: 400 },
      );
    }

    const { scoreTime, slot } = resolveScoreTime(dateStr, now);

    // キャッシュキーを生成
    const cacheKey = generateCacheKey(CACHE_PREFIX.SCORE, {
      lat: roundCoordinate(latitude, CACHE_KEY_COORDINATE_PRECISION),
      lon: roundCoordinate(longitude, CACHE_KEY_COORDINATE_PRECISION),
      prefecture: prefectureCode,
      port: portCode,
      date: dateStr,
      ...(slot ? { slot } : {}),
    });

    // キャッシュを使用してスコアを計算
    if (!skipCache) {
      const cachedResult = await withCache<ScoringResponse>(
        cacheKey,
        CACHE_TTL.SCORE,
        async () => {
          return await computeScore(
            latitude,
            longitude,
            prefectureCode,
            portCode,
            dateStr,
            scoreTime,
          );
        },
        reviveScoringDates,
      );

      return NextResponse.json(cachedResult.data, {
        headers: {
          'X-From-Cache': cachedResult.fromCache ? 'true' : 'false',
          // private にすること。認証必須になったので public だと共有キャッシュ
          // （CDN・中間プロキシ）がこの応答を保存でき、以降の同一 URL への
          // 未認証リクエストがオリジンに届かず authorized() を通らないまま
          // 配られうる。ブラウザ側のキャッシュは private でも従来どおり効く。
          'Cache-Control': 'private, max-age=1800', // 30分
        },
      });
    }

    // キャッシュをスキップして直接計算
    const result = await computeScore(
      latitude,
      longitude,
      prefectureCode,
      portCode,
      dateStr,
      scoreTime,
    );

    return NextResponse.json(result, {
      headers: {
        'X-From-Cache': 'false',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    if (error instanceof UnknownPortError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof ApiError) {
      return createApiErrorResponse(error, { endpoint: '/api/scores' });
    }
    logger.error({ err: error }, 'Scores API error');
    return NextResponse.json({ error: 'Failed to calculate fishing score' }, { status: 500 });
  }
}

/**
 * スコアを計算するヘルパー関数
 */
async function computeScore(
  latitude: number,
  longitude: number,
  prefectureCode: string,
  portCode: string,
  dateStr: string,
  scoreTime: Date,
): Promise<ScoringResponse> {
  // 天気と潮汐は互いに依存しないので並べて呼ぶ（#432）。
  // Promise.all ではなく allSettled にするのは、両方が失敗したときに、順番に呼んでいた頃と同じく
  // 天気の失敗を理由にするため（先に失敗したほうが選ばれると、エラーの3分類が揺れる）。
  // 片方が失敗しても、もう片方の完了までは待つ。成功した側はキャッシュに載るので無駄にならない。
  const [weatherResult, tideResult] = await Promise.allSettled([
    getCurrentWeather(latitude, longitude, { skipCache: false }),
    getTideData(prefectureCode, portCode, dateStr, { skipCache: false }),
  ]);
  if (weatherResult.status === 'rejected') throw weatherResult.reason;
  if (tideResult.status === 'rejected') throw tideResult.reason;
  const weatherResponse = weatherResult.value;
  const tideResponse = tideResult.value;

  // スコアを計算
  const fishingScore = calculateFishingScore(tideResponse.data, weatherResponse.data, scoreTime);

  return {
    score: fishingScore,
    fromCache: weatherResponse.fromCache && tideResponse.fromCache,
  };
}
