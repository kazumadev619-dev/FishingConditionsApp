import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { createDatabaseErrorResponse } from '@/lib/apiErrorUtils';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { isValidUUID } from '@/lib/validators';
import type { FavoriteLocation, FavoritesResponse } from '@/types/favorites';
import { MAX_FAVORITES_PER_USER } from '../limits';

export async function GET(): Promise<NextResponse<FavoritesResponse | { error: string }>> {
  try {
    const session = await auth();
    const userId = session?.user?.id;

    if (!isValidUUID(userId)) {
      logger.error({ userId }, 'GET favorites: Invalid user ID in session');
      return NextResponse.json({ error: 'Invalid session' }, { status: 401 });
    }

    const favorites = await prisma.user_favorites.findMany({
      where: { user_id: userId },
      include: { location: true },
      orderBy: { created_at: 'desc' },
      take: MAX_FAVORITES_PER_USER,
    });

    const favoriteLocations: FavoriteLocation[] = favorites
      .slice(0, MAX_FAVORITES_PER_USER)
      .map((fav) => ({
        id: fav.id,
        locationId: fav.location_id,
        name: fav.location.name,
        latitude: fav.location.latitude,
        longitude: fav.location.longitude,
        region: fav.location.region,
        prefecture: fav.location.prefecture,
        createdAt: fav.created_at.toISOString(),
      }));

    return NextResponse.json({
      favorites: favoriteLocations,
      count: favoriteLocations.length,
    });
  } catch (error) {
    const dbResponse = createDatabaseErrorResponse(error, {
      endpoint: '/api/favorites',
      method: 'GET',
    });
    if (dbResponse) return dbResponse;

    logger.error({ error }, 'Failed to fetch favorites');
    return NextResponse.json({ error: 'Failed to fetch favorites' }, { status: 500 });
  }
}
