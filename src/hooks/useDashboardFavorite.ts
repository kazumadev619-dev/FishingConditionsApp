'use client';

import { useRouter } from 'next/navigation';
import { type Dispatch, type SetStateAction, useCallback, useState } from 'react';
import { useFavorites } from '@/components/providers/favorites-provider';
import type { ApiFailure, ApiResult } from '@/lib/api/apiRequest';
import type { FavoriteRequest } from '@/types/favorites';

interface LocationSource {
  type: 'port' | 'coordinates';
  portId?: string;
  coordinates?: { lat: number; lng: number; name: string };
}

interface DashboardLocation {
  id?: string;
  name?: string;
  source?: LocationSource;
}

interface ToggleFailure {
  failure: ApiFailure;
  /** ハートがこの状態のあいだだけ出す */
  whileFavorite: boolean;
}

/** 場所（placeKey）ごとの、最後に押した操作の失敗 */
export type ToggleFailures = Partial<Record<string, ToggleFailure>>;

interface ToggleActions {
  isFavorite: boolean;
  addFavorite: (request: FavoriteRequest, name?: string) => Promise<ApiResult<string>>;
  removeFavorite: (locationId: string) => Promise<ApiFailure | null>;
  /** 登録済みと分かった場所のダッシュボードへ移る */
  showLocation: (locationId: string) => void;
}

function toRequest({ id, source }: DashboardLocation): FavoriteRequest | null {
  // 港は location.id より先に見る。共有の行を港のデータに揃えるのは港の経路だけなので
  if (source?.type === 'port' && source.portId) return { portId: source.portId };
  if (id) return { locationId: id };
  if (source?.type === 'coordinates' && source.coordinates) {
    return { coordinates: source.coordinates };
  }
  return null;
}

const placeKey = (location: DashboardLocation) =>
  location.id || JSON.stringify(toRequest(location));

/** 今の場所とハートの状態に当てはまる失敗。別の操作で状態が変わっていれば出さない */
export function visibleFailure(
  failures: ToggleFailures,
  location: DashboardLocation,
  isFavorite: boolean,
): ApiFailure | null {
  const failed = failures[placeKey(location)];
  return failed?.whileFavorite === isFavorite ? failed.failure : null;
}

/** React の外に出してあるのはテストのため（createFavoritesFetcher と同じ形） */
export function createFavoriteToggler(setFailures: Dispatch<SetStateAction<ToggleFailures>>) {
  const presses = new Map<string, number>();
  const addingWithoutId = new Set<string>();

  return async (
    location: DashboardLocation,
    { isFavorite, addFavorite, removeFavorite, showLocation }: ToggleActions,
  ) => {
    const request = toRequest(location);
    if (!request) return;
    const place = placeKey(location);
    // id の無い場所は、登録するまでハートが変わらない。連打で送ると、自分の1回目のせいで 409 になる
    if (addingWithoutId.has(place)) return;

    const press = (presses.get(place) ?? 0) + 1;
    presses.set(place, press);
    setFailures((prev) => ({ ...prev, [place]: undefined }));
    // 続けて押したときは、最後に押した操作の失敗だけを出す
    const report = (failure: ApiFailure, whileFavorite: boolean, shownAt = place) => {
      if (presses.get(place) !== press) return;
      setFailures((prev) => ({ ...prev, [shownAt]: { failure, whileFavorite } }));
    };

    if (location.id && isFavorite) {
      const failure = await removeFavorite(location.id);
      if (failure) report(failure, true);
      return;
    }

    if (!location.id) addingWithoutId.add(place);
    const result = await addFavorite(request, location.name);
    addingWithoutId.delete(place);

    if (result.kind === 'success') showLocation(result.data);
    if (result.kind !== 'failure') return;
    const { locationId } = result.failure;
    if (locationId) {
      // 登録済み（409）。文は、移った先の場所で出す
      report(result.failure, true, locationId);
      showLocation(locationId);
    } else {
      report(result.failure, false);
    }
  };
}

export function useDashboardFavorite(location: DashboardLocation) {
  const router = useRouter();
  const { isFavorite: checkIsFavorite, addFavorite, removeFavorite, isLoading } = useFavorites();
  const [failures, setFailures] = useState<ToggleFailures>({});
  const [toggle] = useState(() => createFavoriteToggler(setFailures));

  const isFavorite = checkIsFavorite(location.id || '');
  // ハートの状態が変わって当てはまらなくなった失敗は、状態が戻っても出さないよう捨てる。
  // 同じ場所で変わったときだけ見る。先に押した削除の答えを待つ間に追加が失敗すると、その時点では
  // 登録済みに見えるので、ここで捨てると、削除が済んだあとに出すべき文まで消える
  const place = placeKey(location);
  const [prevHeart, setPrevHeart] = useState({ place, isFavorite });
  if (place !== prevHeart.place || isFavorite !== prevHeart.isFavorite) {
    setPrevHeart({ place, isFavorite });
    if (place === prevHeart.place && !visibleFailure(failures, location, isFavorite)) {
      setFailures((prev) => ({ ...prev, [place]: undefined }));
    }
  }
  const failure = visibleFailure(failures, location, isFavorite);

  const handleToggleFavorite = useCallback(
    () =>
      toggle(location, {
        isFavorite,
        addFavorite,
        removeFavorite,
        showLocation: (id) => router.replace(`/dashboard?locationId=${id}`),
      }),
    [toggle, location, isFavorite, addFavorite, removeFavorite, router],
  );

  return { isFavorite, isLoading, failure, handleToggleFavorite };
}
