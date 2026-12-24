import { type NextRequest, NextResponse } from 'next/server';
import { ApiError, UnknownPortError } from '@/lib/api/types';
import { createApiErrorResponse } from '@/lib/apiErrorUtils';
import { createErrorResponse } from '@/lib/apiResponseHandler';
import { logger } from '@/lib/logger';
import { withUserRateLimit } from '@/lib/rateLimit';
import { withServerTiming } from '@/lib/serverTiming';
import { getTideData } from '@/lib/tideService';
import { formatDateInJapan } from '@/lib/utils/dateUtils';
import {
  DATE_RANGE_DAYS,
  isDateWithinRange,
  isValidDateString,
  PORT_CODE_REGEX,
  PREFECTURE_CODE_REGEX,
} from '@/lib/validators';

export const GET = withServerTiming('tide', (request: NextRequest) =>
  withUserRateLimit('tide', () => handleGet(request)),
);

async function handleGet(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const prefectureCode = searchParams.get('prefectureCode');
    const portCode = searchParams.get('portCode');
    // 今日の補完と範囲の検査で同じ時刻を使う（途中で日付が変わっても食い違わない）
    const now = new Date();
    const date = searchParams.get('date') || formatDateInJapan(now);
    const range = (searchParams.get('range') as 'day' | 'week' | 'month') || 'week';

    if (!prefectureCode) {
      return createErrorResponse('Missing required parameter: prefectureCode', 400);
    }

    if (!portCode) {
      return createErrorResponse('Missing required parameter: portCode', 400);
    }

    if (!PREFECTURE_CODE_REGEX.test(prefectureCode)) {
      return createErrorResponse('Invalid prefectureCode format', 400);
    }

    if (!PORT_CODE_REGEX.test(portCode)) {
      return createErrorResponse('Invalid portCode format', 400);
    }

    if (!isValidDateString(date)) {
      return createErrorResponse('Invalid date. Use an existing date in YYYY-MM-DD format', 400);
    }

    if (!isDateWithinRange(date, now)) {
      return createErrorResponse(
        `Invalid date. Must be from today to ${DATE_RANGE_DAYS} days ahead (JST)`,
        400,
      );
    }

    if (!['day', 'week', 'month'].includes(range)) {
      return createErrorResponse('Invalid range. Must be one of: day, week, month', 400);
    }

    const response = await getTideData(prefectureCode, portCode, date, { range });

    return NextResponse.json(
      {
        status: 200,
        data: response.data,
        meta: {
          fromCache: response.fromCache,
          fetchedAt: response.fetchedAt,
        },
      },
      {
        status: 200,
        headers: {
          // private にすること。認証必須になったので public だと共有キャッシュ
          // が保存でき、未認証リクエストが authorized() を通らないまま配られうる。
          'Cache-Control': response.fromCache ? 'private, max-age=3600' : 'private, max-age=300',
        },
      },
    );
  } catch (error) {
    if (error instanceof UnknownPortError) {
      return createErrorResponse(error.message, 400);
    }
    if (error instanceof ApiError) {
      return createApiErrorResponse(error, { endpoint: '/api/conditions/tide' });
    }
    logger.error({ err: error }, 'Tide API error');
    return createErrorResponse('Failed to fetch tide data', 500);
  }
}
