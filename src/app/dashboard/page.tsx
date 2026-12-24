import { DashboardGrid } from '@/components/organisms/DashboardGrid';
import { ApiError, ApiErrorType } from '@/lib/api/types';
import { getErrorMessage, logApiError, logDatabaseError } from '@/lib/apiErrorUtils';
import { logger } from '@/lib/logger';
import { getCurrentWeather } from '@/lib/openWeatherService';
import { calculateFishingScore } from '@/lib/scoring';
import { getTideData } from '@/lib/tideService';
import { getTimeCategory, getTimeExplanation } from '@/lib/utils/dashboardUtils';
import { formatDateInJapan } from '@/lib/utils/dateUtils';
import type { DashboardData } from '@/types/dashboard';
import { type DashboardSearchParams, resolveLocation } from './resolveLocation';
import { ApiUnavailable } from './UnavailableCard';

export const dynamic = 'force-dynamic';

type PageProps = {
  searchParams: Promise<DashboardSearchParams>;
};

// 上流の障害（異常）はここで API_ERROR にする。本番の error.tsx には例外の型が届かず、
// 想定外と見分けられない（#482）。それ以外は投げて error.tsx に任せる
function handleUpstreamFailure(reason: unknown) {
  if (!(reason instanceof ApiError)) throw reason;
  logApiError(reason, { endpoint: '/dashboard' });
  // 上限は待てば使えるので、そう分かる文言にする
  const message = reason.type === ApiErrorType.RATE_LIMITED ? getErrorMessage(reason) : undefined;
  return <ApiUnavailable message={message} />;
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
    // 地点の解決の DB 障害は、上流の障害と同じ再試行の画面にする（#482）
    if (!logDatabaseError(error, { endpoint: '/dashboard' })) throw error;
    return <ApiUnavailable />;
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
