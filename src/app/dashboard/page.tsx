import { DashboardGrid } from '@/components/organisms/DashboardGrid';
import { logger } from '@/lib/logger';
import { getCurrentWeather } from '@/lib/openWeatherService';
import { calculateFishingScore } from '@/lib/scoring';
import { getTideData } from '@/lib/tideService';
import { getTimeCategory, getTimeExplanation } from '@/lib/utils/dashboardUtils';
import { formatDateInJapan } from '@/lib/utils/dateUtils';
import type { DashboardData } from '@/types/dashboard';
import { type DashboardSearchParams, resolveLocation } from './resolveLocation';

export const dynamic = 'force-dynamic';

type PageProps = {
  searchParams: Promise<DashboardSearchParams>;
};

export default async function DashboardPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const currentTime = new Date();
  const today = formatDateInJapan(currentTime);

  // URLクエリパラメータから釣り場情報を解決
  const location = await resolveLocation(params);
  logger.info(
    { prefectureCode: location.prefectureCode, portCode: location.portCode },
    'ダッシュボード地点取得',
  );

  // /api/scores（#432）と同じく並べて呼ぶ（#488）。両方失敗したら、先に失敗したほうではなく
  // 天気の失敗を投げる（順番に呼んでいた頃と同じ）
  const [weatherResult, tideResult] = await Promise.allSettled([
    getCurrentWeather(location.latitude, location.longitude),
    getTideData(location.prefectureCode, location.portCode, today),
  ]);
  if (weatherResult.status === 'rejected') throw weatherResult.reason;
  if (tideResult.status === 'rejected') throw tideResult.reason;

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
