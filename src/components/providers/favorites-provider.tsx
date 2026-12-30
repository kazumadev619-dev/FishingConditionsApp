'use client';

import { createContext, useCallback, useContext, useMemo } from 'react';
import { useFavoritesFetch } from '@/hooks/useFavoritesFetch';
import { useFavoritesOptimistic } from '@/hooks/useFavoritesOptimistic';
import type { ApiFailure, ApiResult } from '@/lib/api/apiRequest';
import type { FavoriteLocation, FavoriteRequest } from '@/types/favorites';

interface FavoritesContextValue {
  favorites: FavoriteLocation[];
  isLoading: boolean;
  /** 一度でも読み込めたか。読み込めたあとの取り直しの失敗では、前の一覧が残る */
  hasLoaded: boolean;
  error: ApiFailure | null;
  /** お気に入り追加。成功時は登録されたlocationIdを返す。name は、取り直すまで一覧に出す名前 */
  addFavorite: (request: FavoriteRequest, name?: string) => Promise<ApiResult<string>>;
  /** お気に入り削除。失敗したときだけ、その失敗を返す。あとから同じ場所を押し直していれば返さない */
  removeFavorite: (locationId: string) => Promise<ApiFailure | null>;
  isFavorite: (locationId: string) => boolean;
  refetch: () => void;
}

const FavoritesContext = createContext<FavoritesContextValue | null>(null);

/**
 * お気に入りの状態をダッシュボード全体で1つに揃える。
 *
 * 以前は useFavorites を呼ぶたびに独立した useState ができていたため、
 * ダッシュボードのハートとサイドバーのお気に入り一覧が別々の配列を見ていた。
 * 追加してもリロードするまで一覧に出てこなかったのはこれが原因（#77）。
 * ついでに、同じ一覧の GET が画面あたり3回走っていたのも1回になる。
 */
export function FavoritesProvider({ children }: { children: React.ReactNode }) {
  const { favorites, isLoading, hasLoaded, error, fetchFavorites, list } = useFavoritesFetch();
  const { addFavorite, removeFavorite } = useFavoritesOptimistic({ list, fetchFavorites });

  const isFavorite = useCallback(
    (locationId: string) => favorites.some((fav) => fav.locationId === locationId),
    [favorites],
  );

  const refetch = useCallback(() => {
    fetchFavorites();
  }, [fetchFavorites]);

  const value = useMemo(
    () => ({
      favorites,
      isLoading,
      hasLoaded,
      error,
      addFavorite,
      removeFavorite,
      isFavorite,
      refetch,
    }),
    [favorites, isLoading, hasLoaded, error, addFavorite, removeFavorite, isFavorite, refetch],
  );

  return <FavoritesContext.Provider value={value}>{children}</FavoritesContext.Provider>;
}

export function useFavorites(): FavoritesContextValue {
  const context = useContext(FavoritesContext);

  if (!context) {
    // 握りつぶすと「一覧が更新されない」が静かに戻るので、気づける形で落とす
    throw new Error('useFavorites は FavoritesProvider の内側でのみ使える');
  }

  return context;
}
