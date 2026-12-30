'use client';

import type { Dispatch, SetStateAction } from 'react';
import { useEffect, useState } from 'react';
import { type ApiFailure, requestApi } from '@/lib/api/apiRequest';
import { logger } from '@/lib/logger';
import { getFailureMessage } from '@/lib/utils/failureMessage';
import type { FavoriteLocation, FavoritesResponse } from '@/types/favorites';
import { createFavoriteList } from './favoriteList';

interface FetcherSetters {
  setFavorites: (favorites: FavoriteLocation[]) => void;
  setIsLoading: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<ApiFailure | null>>;
}

/** React の外に出してあるのはテストのため（jsdom を入れずに state の遷移を確かめる） */
export function createFavoritesFetcher({ setFavorites, setIsLoading, setError }: FetcherSetters) {
  const list = createFavoriteList(setFavorites);
  let latest = 0;

  const fetchFavorites = async () => {
    // 取り直しが重なったら最後に始めたものだけを反映する。
    // 先に始めた方が後から返ると、古い一覧で上書きしてしまう（#217）
    const seq = ++latest;

    const result = await requestApi<Partial<FavoritesResponse> | null>('/api/favorites');
    if (result.kind === 'aborted' || seq !== latest) return;
    // isLoading は初回だけ。取り直しのたびに立てると、FavoriteTab が一覧ごと
    // スピナーに置き換わって点滅し、ダッシュボードのハートも押せなくなる（#217）
    setIsLoading(false);

    if (result.kind === 'failure') {
      list.clear();
      setError(result.failure);
      return;
    }
    const favorites = result.data?.favorites;
    if (!Array.isArray(favorites) || favorites.some((fav) => typeof fav?.locationId !== 'string')) {
      // 200 でも一覧が無いか行が壊れていれば、0件ではなく想定外の失敗として 500 と同じ扱いにする
      logger.error({ url: '/api/favorites' }, 'API success response had no valid favorites array');
      const { message, canRetry } = getFailureMessage({ status: 500 });
      list.clear();
      setError({ message, canRetry, errors: [] });
      return;
    }
    list.replace(favorites);
    setError(null);
  };

  return { list, fetchFavorites };
}

export function useFavoritesFetch() {
  const [favorites, setFavorites] = useState<FavoriteLocation[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<ApiFailure | null>(null);
  const [{ list, fetchFavorites }] = useState(() =>
    createFavoritesFetcher({ setFavorites, setIsLoading, setError }),
  );

  useEffect(() => {
    fetchFavorites();
  }, [fetchFavorites]);

  return { favorites, isLoading, error, fetchFavorites, list };
}
