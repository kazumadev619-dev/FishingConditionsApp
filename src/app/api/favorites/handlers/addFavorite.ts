import { type NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@/generated/prisma/client';
import { createDatabaseErrorResponse, isDatabaseUnavailableError } from '@/lib/apiErrorUtils';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { CONSTRAINTS, isViolationOf } from '@/lib/prismaConstraints';
import { withUserRateLimit } from '@/lib/rateLimit';
import { readBodyWithin, SMALL_BODY_LIMIT_BYTES } from '@/lib/requestBody';
import { isValidUUID } from '@/lib/validators';
import type {
  FavoriteAddResponse,
  FavoriteErrorResponse,
  FavoriteRequest,
} from '@/types/favorites';
import { MAX_FAVORITES_PER_USER } from '../limits';
import { resolveLocationId, validateFavoriteRequest } from '../services/locationResolver';

type AddFavoriteResponse = NextResponse<FavoriteAddResponse | FavoriteErrorResponse>;

/**
 * user_favorites への登録で Prisma が返した既知のエラーをレスポンスに変換する。
 * 既知の形でなければ null を返し、呼び出し元で 500 として扱う。
 */
function toKnownErrorResponse(error: unknown, locationId: string): AddFavoriteResponse | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return null;
  }

  switch (error.code) {
    case 'P2002':
      // 既に登録済み。どの地点かは確定しているので locationId を返し、
      // クライアントが「未登録」の表示から正しい状態へ復帰できるようにする（#78）
      logger.warn({ locationId }, 'POST favorites: already in favorites');
      return NextResponse.json(
        { error: 'Already added to favorites', locationId },
        { status: 409 },
      );

    case 'P2003': {
      // error.meta の形は driver adapter の有無とバージョンで変わるため、
      // meta.constraint を直接読まない（#161）
      if (isViolationOf(error, CONSTRAINTS.favoritesUserId)) {
        return NextResponse.json({ error: 'User not found' }, { status: 401 });
      }
      return NextResponse.json({ error: 'Location not found' }, { status: 404 });
    }

    default:
      if (isDatabaseUnavailableError(error)) {
        return null;
      }
      logger.error({ code: error.code }, 'Unhandled Prisma error code');
      return null;
  }
}

export const POST = (request: NextRequest) =>
  withUserRateLimit('favorites-add', (userId) => addFavorite(request, userId));

async function addFavorite(request: NextRequest, userId: string): Promise<AddFavoriteResponse> {
  try {
    if (!isValidUUID(userId)) {
      logger.error({ userId }, 'POST favorites: Invalid user ID in session');
      return NextResponse.json({ error: 'Invalid session' }, { status: 401 });
    }

    let body: FavoriteRequest | null;
    try {
      const text = await readBodyWithin(request, SMALL_BODY_LIMIT_BYTES);
      if (text === null) {
        return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
      }
      body = JSON.parse(text);
    } catch {
      // 本文が JSON でないのは入力の誤り。500 にすると障害として数えられる（#330）
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
    }
    if (typeof body !== 'object' || body === null) {
      return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
    }

    const invalid = validateFavoriteRequest(body);
    if (invalid) {
      return invalid;
    }

    // locations を作る前に数える。上限の判定と登録は別々の問い合わせなので、
    // 同時に送られると上限を少し超えうる
    if (
      (await prisma.user_favorites.count({ where: { user_id: userId } })) >= MAX_FAVORITES_PER_USER
    ) {
      return NextResponse.json({ error: 'Favorites limit reached' }, { status: 422 });
    }

    const result = await resolveLocationId(body);

    if (!result.success) {
      return result.response;
    }

    try {
      await prisma.user_favorites.create({
        data: {
          user_id: userId,
          location_id: result.locationId,
        },
      });
    } catch (error) {
      const known = toKnownErrorResponse(error, result.locationId);
      if (known) {
        return known;
      }
      throw error;
    }

    return NextResponse.json({ success: true, locationId: result.locationId });
  } catch (error) {
    const dbResponse = createDatabaseErrorResponse(error, {
      endpoint: '/api/favorites',
      method: 'POST',
    });
    if (dbResponse) return dbResponse;

    logger.error({ error }, 'Failed to add favorite');
    return NextResponse.json({ error: 'Failed to add favorite' }, { status: 500 });
  }
}
