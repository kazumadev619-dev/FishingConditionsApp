// src/hooks/useFavoritesOptimistic.ts
'use client';

import { useCallback } from 'react';
import { type ApiFailure, type ApiResult, requestApi } from '@/lib/api/apiRequest';
import { logger } from '@/lib/logger';
import { getFailureMessage } from '@/lib/utils/failureMessage';
import type { FavoriteAddResponse, FavoriteRequest } from '@/types/favorites';
import type { FavoriteList } from './favoriteList';

interface UseFavoritesOptimisticProps {
  /** 確定した行と、処理中の操作。押したときと答えが届いたときに伝える */
  list: FavoriteList;
  fetchFavorites: () => Promise<void>;
}

/**
 * どの答え（失敗も）のあとにも、一覧を取り直す。続けて押した操作の答えがどの順に届いても、
 * 最後の取り直しでサーバの状態に合う。先に始まっていた古い取り直しの答えも、これで捨てられる。
 * 表示は先に合わせてあるので、取り直しは待たない。
 */
export function useFavoritesOptimistic({ list, fetchFavorites }: UseFavoritesOptimisticProps) {
  const addFavorite = useCallback(
    async (request: FavoriteRequest, name = ''): Promise<ApiResult<string>> => {
      const settle = list.startAdd(request, name);
      const result = await requestApi<Partial<FavoriteAddResponse> | null>('/api/favorites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });

      const newLocationId = result.kind === 'success' ? result.data?.locationId : undefined;
      const isAdded = typeof newLocationId === 'string' && newLocationId !== '';
      // 409 なら、サーバ上では既に登録済み。未登録の表示に戻すと「登録済みなのにハートが灰色」に
      // なるので、付いてくる locationId で登録済みにする（#78）
      const existingId = result.kind === 'failure' ? result.failure.locationId : undefined;
      settle(isAdded ? newLocationId : existingId);
      void fetchFavorites();

      if (isAdded) return { kind: 'success', data: newLocationId };
      if (result.kind !== 'success') return result;

      // 200 でも登録した場所が分からなければ、想定外の失敗として 500 と同じ扱いにする
      logger.error({ url: '/api/favorites' }, 'API success response had no valid locationId');
      const { message, canRetry } = getFailureMessage({ status: 500 });
      return { kind: 'failure', failure: { message, canRetry, errors: [] } };
    },
    [list, fetchFavorites],
  );

  const removeFavorite = useCallback(
    async (locationId: string): Promise<ApiFailure | null> => {
      const settle = list.startRemove(locationId);
      const result = await requestApi(`/api/favorites?locationId=${locationId}`, {
        method: 'DELETE',
      });

      // 404 は、もう登録されていない（DELETE /api/favorites が 404 を返すのはこのときだけ）。
      // 通信が切れたあとの再試行などで起きる。削除できたものとして扱う（#583）
      const failure = result.kind === 'failure' && !result.failure.notFound ? result.failure : null;
      const isLatest = settle(failure === null);
      void fetchFavorites();
      // あとから同じ場所を登録し直していれば、前の登録の失敗は出さない。「再試行」で新しい登録が消える
      return isLatest ? failure : null;
    },
    [list, fetchFavorites],
  );

  return { addFavorite, removeFavorite };
}
