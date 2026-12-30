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
      if (typeof newLocationId === 'string' && newLocationId !== '') {
        settle({ kind: 'added', locationId: newLocationId });
        await fetchFavorites();
        return { kind: 'success', data: newLocationId };
      }

      if (result.kind === 'failure' && result.failure.type === '/problems/already-favorited') {
        // サーバ上では既に登録済み。未登録の表示に戻すと
        // 「登録済みなのにハートが灰色」という誤った表示になってしまうので、
        // 登録済みにして、一覧を取り直して UI を実態に合わせる（#78）
        const { locationId } = result.failure;
        settle(locationId ? { kind: 'registered', locationId } : { kind: 'failed' });
        await fetchFavorites();
        return result;
      }

      settle({ kind: 'failed' });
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
      // 通信が切れたあとの再試行などで起きる。削除できたものとして扱う（#583）。
      // 同じ場所の追加があとから処理されて、登録済みになっていることもあるので、一覧を取り直して合わせる
      if (result.kind === 'failure' && result.failure.notFound) {
        settle('missing');
        await fetchFavorites();
        return null;
      }
      if (result.kind === 'failure') {
        settle('failed');
        return result.failure;
      }
      settle('removed');
      return null;
    },
    [list, fetchFavorites],
  );

  return { addFavorite, removeFavorite };
}
