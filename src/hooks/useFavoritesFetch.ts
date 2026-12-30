'use client';

import type { Dispatch, SetStateAction } from 'react';
import { useEffect, useState } from 'react';
import { type ApiFailure, requestApi } from '@/lib/api/apiRequest';
import { logger } from '@/lib/logger';
import { getFailureMessage } from '@/lib/utils/failureMessage';
import type { FavoriteLocation, FavoritesResponse } from '@/types/favorites';

/** まだサーバの応答が返っていない楽観操作。useFavoritesOptimistic が出し入れする */
export interface PendingFavoriteOps {
  /** 一時行の id → 一時行。挿入順（古い順） */
  adds: Map<string, FavoriteLocation>;
  /** 楽観的に消した行の locationId */
  removes: Set<string>;
}

/**
 * 取り直した一覧に、処理中の楽観操作を重ね直す（#217）。
 * 丸ごと置き換えると、処理中の追加の一時行が消え、処理中の削除で消した行が戻って見える。
 */
export function overlayPending(
  server: FavoriteLocation[],
  pending: PendingFavoriteOps,
): FavoriteLocation[] {
  const onServer = new Set(server.map((fav) => fav.locationId));
  // 一時行は新しい順に先頭へ（楽観更新と同じ並び）。サーバに既に載った地点は二重にしない。
  // ponytail: portId / 座標での追加は一時行の locationId が仮なので、POST の確定後、
  // その追加自身の取り直しより先に別の取り直しが返ると一瞬二重に見える。自身の取り直しで消える。
  // 上げる条件: 二重表示の報告が出たとき。直し方は、一時行を locationId でなく tempId で突き合わせる。
  const temps = Array.from(pending.adds.values())
    .reverse()
    .filter((fav) => !onServer.has(fav.locationId));
  return [...temps, ...server.filter((fav) => !pending.removes.has(fav.locationId))];
}

interface FetcherSetters {
  setFavorites: Dispatch<SetStateAction<FavoriteLocation[]>>;
  setIsLoading: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<ApiFailure | null>>;
}

/** React の外に出してあるのはテストのため（jsdom を入れずに state の遷移を確かめる） */
export function createFavoritesFetcher({ setFavorites, setIsLoading, setError }: FetcherSetters) {
  const pending: PendingFavoriteOps = { adds: new Map(), removes: new Set() };
  let latest = 0;

  const fetchFavorites = async () => {
    // 取り直しが重なったら最後に始めたものだけを反映する。
    // 先に始めた方が後から返ると、古い一覧で上書きしてしまう（#217）
    const seq = ++latest;
    // isLoading は初回だけ。取り直しのたびに立てると、FavoriteTab が一覧ごと
    // スピナーに置き換わって点滅し、ダッシュボードのハートも押せなくなる（#217）
    const show = (favorites: FavoriteLocation[], error: ApiFailure | null) => {
      if (seq !== latest) return;
      setFavorites(favorites);
      setError(error);
      setIsLoading(false);
    };

    const result = await requestApi<Partial<FavoritesResponse> | null>('/api/favorites');
    if (result.kind === 'aborted') return;

    if (result.kind === 'failure') {
      show([], result.failure);
      return;
    }
    const favorites = result.data?.favorites;
    if (!Array.isArray(favorites) || favorites.some((fav) => typeof fav?.locationId !== 'string')) {
      // 200 でも一覧が無いか行が壊れていれば、0件ではなく想定外の失敗として 500 と同じ扱いにする
      logger.error({ url: '/api/favorites' }, 'API success response had no valid favorites array');
      const { message, canRetry } = getFailureMessage({ status: 500 });
      show([], { message, canRetry, errors: [] });
      return;
    }
    show(overlayPending(favorites, pending), null);
  };

  return { pending, fetchFavorites };
}

export function useFavoritesFetch() {
  const [favorites, setFavorites] = useState<FavoriteLocation[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<ApiFailure | null>(null);
  const [{ pending, fetchFavorites }] = useState(() =>
    createFavoritesFetcher({ setFavorites, setIsLoading, setError }),
  );

  useEffect(() => {
    fetchFavorites();
  }, [fetchFavorites]);

  return { favorites, setFavorites, isLoading, error, fetchFavorites, pending };
}
