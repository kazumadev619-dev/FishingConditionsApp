// src/hooks/useFavoritesOptimistic.ts
'use client';

import type { Dispatch, SetStateAction } from 'react';
import { useCallback } from 'react';
import { type ApiFailure, type ApiResult, requestApi } from '@/lib/api/apiRequest';
import { logger } from '@/lib/logger';
import { getFailureMessage } from '@/lib/utils/failureMessage';
import type { FavoriteAddResponse, FavoriteLocation, FavoriteRequest } from '@/types/favorites';
import type { PendingFavoriteOps } from './useFavoritesFetch';

interface UseFavoritesOptimisticProps {
  favorites: FavoriteLocation[];
  setFavorites: Dispatch<SetStateAction<FavoriteLocation[]>>;
  fetchFavorites: () => Promise<void>;
  /** 取り直しで重ね直してもらうため、処理中の操作をここに登録する（#217） */
  pending: PendingFavoriteOps;
}

// 楽観更新の一時行の id。一意でさえあればよいので連番で足りる
let tempSeq = 0;

export function useFavoritesOptimistic({
  favorites,
  setFavorites,
  fetchFavorites,
  pending,
}: UseFavoritesOptimisticProps) {
  const addFavorite = useCallback(
    async (request: FavoriteRequest): Promise<ApiResult<string>> => {
      const { locationId, coordinates } = request;
      // 同時に複数追加したとき、失敗した1件だけを消せるよう毎回別の id にする。
      // FavoriteTab は id を React の key に使うので、固定値だと key も衝突する（#152）
      const tempId = `temp-${++tempSeq}`;
      const tempFavorite: FavoriteLocation = {
        id: tempId,
        locationId: locationId || tempId,
        name: coordinates?.name || '',
        latitude: coordinates?.lat || 0,
        longitude: coordinates?.lng || 0,
        createdAt: new Date().toISOString(),
      };

      pending.adds.set(tempId, tempFavorite);
      // 同じ地点の削除がまだ処理中でも、後から押した追加を優先する。
      // 残すと、追加の取り直しでサーバに登録済みの行が隠れたままになる（#217）
      if (locationId) pending.removes.delete(locationId);
      setFavorites((prev) => [tempFavorite, ...prev]);

      const result = await requestApi<Partial<FavoriteAddResponse> | null>('/api/favorites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });
      // 一時行を外すのは自身の取り直しの直前。早く外すと、応答を待つ間に
      // 返った別の取り直しで一時行が一瞬消える。この後の取り直しでサーバの行に置き換わる
      pending.adds.delete(tempId);

      const newLocationId = result.kind === 'success' ? result.data?.locationId : undefined;
      if (typeof newLocationId === 'string' && newLocationId !== '') {
        await fetchFavorites();
        return { kind: 'success', data: newLocationId };
      }

      if (result.kind === 'failure' && result.failure.type === '/problems/already-favorited') {
        // サーバ上では既に登録済み。ここでロールバックすると
        // 「登録済みなのにハートが灰色」という誤った表示に戻ってしまうので、
        // 一覧を取り直して UI を実態に合わせる（#78）
        await fetchFavorites();
        return result;
      }

      setFavorites((prev) => prev.filter((fav) => fav.id !== tempId));
      if (result.kind !== 'success') return result;

      // 200 でも登録した場所が分からなければ、想定外の失敗として 500 と同じ扱いにする
      logger.error({ url: '/api/favorites' }, 'API success response had no valid locationId');
      const { message, canRetry } = getFailureMessage({ status: 500 });
      return { kind: 'failure', failure: { message, canRetry, errors: [] } };
    },
    [setFavorites, fetchFavorites, pending],
  );

  const removeFavorite = useCallback(
    async (locationId: string): Promise<ApiFailure | null> => {
      const removed = favorites.find((fav) => fav.locationId === locationId);
      pending.removes.add(locationId);
      setFavorites((prev) => prev.filter((fav) => fav.locationId !== locationId));

      const result = await requestApi(`/api/favorites?locationId=${locationId}`, {
        method: 'DELETE',
      });
      pending.removes.delete(locationId);
      // 404 は、もう登録されていない（DELETE /api/favorites が 404 を返すのはこのときだけ）。
      // 通信が切れたあとの再試行などで起きる。削除できたものとして扱う（#583）。
      // 同じ場所の追加があとから処理されて、登録済みになっていることもあるので、一覧を取り直して合わせる
      if (result.kind === 'failure' && result.failure.notFound) {
        await fetchFavorites();
        return null;
      }
      if (result.kind !== 'failure') return null;

      // クリック時点の配列を丸ごと戻すと、その間に成功した別の操作まで巻き戻る。
      // 消した1件だけを、サーバと同じ createdAt の新しい順の位置に戻す（#152）。
      // index やクリック時点の前後の行で決めると、操作や失敗の順番で並びが入れ替わる。
      // createdAt はどちらも toISOString() の文字列なので、文字列比較で新旧が決まる
      if (removed) {
        setFavorites((prev) => {
          if (prev.some((fav) => fav.locationId === locationId)) return prev;
          const at = prev.findIndex((fav) => fav.createdAt < removed.createdAt);
          return at === -1
            ? [...prev, removed]
            : [...prev.slice(0, at), removed, ...prev.slice(at)];
        });
      }
      return result.failure;
    },
    [favorites, setFavorites, fetchFavorites, pending],
  );

  return { addFavorite, removeFavorite };
}
