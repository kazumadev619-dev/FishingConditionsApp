import { DashboardGrid } from '@/components/organisms/DashboardGrid';
import { ApiError, ApiErrorType } from '@/lib/api/types';
import { logApiError, logDatabaseError } from '@/lib/apiErrorUtils';
import { logger } from '@/lib/logger';
import { getCurrentWeather } from '@/lib/openWeatherService';
import { calculateFishingScore } from '@/lib/scoring';
import { getTideData } from '@/lib/tideService';
import { getTimeCategory, getTimeExplanation } from '@/lib/utils/dashboardUtils';
import { formatDateInJapan } from '@/lib/utils/dateUtils';
import { getFailureMessage } from '@/lib/utils/failureMessage';
import type { DashboardData } from '@/types/dashboard';
import { type DashboardSearchParams, resolveLocation } from './resolveLocation';
import { UnavailableCard } from './UnavailableCard';

export const dynamic = 'force-dynamic';

const UNREADABLE_PLACE_MESSAGE = 'この場所を表示できませんでした。';

type PageProps = {
  searchParams: Promise<DashboardSearchParams>;
};

// 失敗のステータスに合わせた文を出す（ADR-015 の4節）。応答の instance が無いので、番号は出さない
function failureScreen(status: number) {
  const { message, canRetry } = getFailureMessage({ status });
  return <UnavailableCard message={message} canRetry={canRetry} />;
}

// 上流の失敗を、画面に使うステータスにする。キーや送り方を断られた 4xx は 500（ADR-014 の4節）。
// 上流の 408 は、自動でやり直す失敗なので除く。キーの設定なしは ADR-014 の表に無いが、
// 待っても直らないので 500 にする。ほかは 502〜504 で、画面はどれも同じなので 502 にまとめる
function toFailureStatus(error: ApiError): 500 | 502 {
  return error.type === ApiErrorType.CLIENT_ERROR && error.statusCode !== 408 ? 500 : 502;
}

// 上流の障害（異常）はここで API_ERROR にする。本番の error.tsx には例外の型が届かず、
// 想定外と見分けられない（#482）。それ以外は投げて error.tsx に任せる
function handleUpstreamFailure(reason: unknown) {
  if (!(reason instanceof ApiError)) throw reason;
  logApiError(reason, { endpoint: '/dashboard' });
  return failureScreen(toFailureStatus(reason));
}

export default async function DashboardPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const currentTime = new Date();
  const today = formatDateInJapan(currentTime);

  // URLクエリパラメータから釣り場情報を解決
  let location: Awaited<ReturnType<typeof resolveLocation>>;
  try {
    location = await resolveLocation(params);
  } catch (error) {
    if (!logDatabaseError(error, { endpoint: '/dashboard' })) throw error;
    return failureScreen(503);
  }
  // 頼まれた場所を読めなければ、別の場所の結果は出さない（ADR-015 の4節）
  if (location === 'rate-limited') return failureScreen(429);
  if (location === 'unreadable') {
    return <UnavailableCard message={UNREADABLE_PLACE_MESSAGE} canRetry={false} />;
  }
  logger.info(
    { prefectureCode: location.prefectureCode, portCode: location.portCode },
    'ダッシュボード地点取得',
  );

  // /api/scores（#432）と同じく並べて呼ぶ（#488）。両方失敗したら、先に失敗したほうではなく
  // 天気の失敗を理由にする（順番に呼んでいた頃と同じ）
  const [weatherResult, tideResult] = await Promise.allSettled([
    getCurrentWeather(location.latitude, location.longitude),
    getTideData(location.prefectureCode, location.portCode, today),
  ]);
  if (weatherResult.status === 'rejected') return handleUpstreamFailure(weatherResult.reason);
  if (tideResult.status === 'rejected') return handleUpstreamFailure(tideResult.reason);

  const weatherData = weatherResult.value.data;
  const tideData = tideResult.value.data;

  const fishingScore = calculateFishingScore(tideData, weatherData, currentTime);

  const todayTideData = tideData.tides.find((t: { date: string }) => t.date === today);

  if (!todayTideData) {
    throw new Error('本日の潮汐データが見つかりません');
  }

  const dashboardData: DashboardData = {
    location,
    fishingScore,
    tideData,
    todayTide: todayTideData.daily,
    weatherData,
    timeScore: {
      score: fishingScore.components.time,
      currentTime,
      sunrise: weatherData.sunrise,
      sunset: weatherData.sunset,
      timeCategory: getTimeCategory(fishingScore.components.time),
      explanation: getTimeExplanation(fishingScore.components.time),
    },
  };

  return <DashboardGrid data={dashboardData} location={location} />;
}
