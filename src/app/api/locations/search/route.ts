import { type NextRequest, NextResponse } from 'next/server';
import { ApiError, ApiErrorType } from '@/lib/api/types';
import { createApiErrorResponse } from '@/lib/apiErrorUtils';
import { createErrorResponse } from '@/lib/apiResponseHandler';
import { isLocationSearchConfigured, searchLocations } from '@/lib/locationService';
import { logger } from '@/lib/logger';
import { withUserRateLimit } from '@/lib/rateLimit';
import { withServerTiming } from '@/lib/serverTiming';
import { isValidQuery, LIMIT_REGEX } from '@/lib/validators';

// Google の上限は、数分で戻るものか1日のものかを見分けられないので、「数分後」と言い切らない
const SEARCH_LIMIT_MESSAGE =
  'ただいま場所の検索を利用できません。検索できる回数の上限に達した可能性があります。時間をおいてお試しください。今日は使えないこともあります。';

export const GET = withServerTiming('locations-search', (request: NextRequest) =>
  withUserRateLimit('locations-search', () => handleGet(request)),
);

async function handleGet(request: NextRequest) {
  try {
    if (!isLocationSearchConfigured()) {
      logger.error('GOOGLE_MAPS_API_KEY is not configured');
      return createErrorResponse('Location search is not configured', 503, 'API_NOT_CONFIGURED');
    }

    const searchParams = request.nextUrl.searchParams;
    const query = searchParams.get('q')?.trim();
    const limitParam = searchParams.get('limit') || '10';

    if (!query) {
      return createErrorResponse('Missing required parameter: q', 400);
    }

    if (query.length < 2) {
      return createErrorResponse('Search query must be at least 2 characters', 400);
    }

    if (query.length > 200) {
      return createErrorResponse('Search query must be less than 200 characters', 400);
    }

    if (!isValidQuery(query)) {
      return createErrorResponse('Search query contains invalid characters', 400);
    }

    if (!LIMIT_REGEX.test(limitParam)) {
      return createErrorResponse('Invalid limit parameter. Must be a positive number.', 400);
    }

    const limit = Math.min(parseInt(limitParam, 10), 50);
    if (limit < 1) {
      return createErrorResponse('Limit must be at least 1', 400);
    }

    const response = await searchLocations(query, { limit });

    return NextResponse.json(
      {
        status: 200,
        data: response.data,
        meta: {
          query: response.query,
          count: response.data.length,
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
    if (error instanceof ApiError) {
      return createApiErrorResponse(
        error,
        { endpoint: '/api/locations/search' },
        undefined,
        error.type === ApiErrorType.RATE_LIMITED ? SEARCH_LIMIT_MESSAGE : undefined,
      );
    }
    logger.error({ err: error }, 'Location search API error');
    return createErrorResponse('Failed to search locations', 500);
  }
}
