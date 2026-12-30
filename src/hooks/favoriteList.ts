import type { FavoriteLocation, FavoriteRequest } from '@/types/favorites';

/** サーバーの答え。registered は、もう登録されていた（409）。missing は、もう登録が無かった（404） */
type AddOutcome = { kind: 'added' | 'registered'; locationId: string } | { kind: 'failed' };
type RemoveOutcome = 'removed' | 'missing' | 'failed';

// 楽観更新の一時行の id。一意でさえあればよいので連番で足りる
let tempSeq = 0;

/**
 * 画面に出すお気に入りの一覧。サーバーで確定した行と、答えを待っている操作を分けて持ち、
 * 変わるたびに2つから組み立てて渡す。
 *
 * 画面の一覧を直接書き換えると、取り直しで処理中の操作が消えたり（#217）、
 * 失敗した操作を巻き戻すときに別の操作まで戻ったりする（#152）。
 */
export function createFavoriteList(show: (favorites: FavoriteLocation[]) => void) {
  let confirmed: FavoriteLocation[] = [];
  /** 一時行の id → 一時行。挿入順（古い順） */
  const adds = new Map<string, FavoriteLocation>();
  /** 削除を待っている locationId → 何番目に押したか */
  const removes = new Map<string, number>();
  /** locationId → 成功した操作のうち、最後に押したもの。答えは押した順に届くとは限らない */
  const lastDone = new Map<string, number>();
  let presses = 0;

  const update = () => {
    const known = new Set(confirmed.map((fav) => fav.locationId));
    // 一時行は新しい順に先頭へ。確定した行に既にある地点は二重にしない。
    // ponytail: 港・座標での追加は一時行の locationId が仮なので、POST の確定後、答えが届く前に
    // 別の取り直しが返ると一瞬二重に見える。答えが届けば消える。
    const temps = [...adds.values()].reverse().filter((fav) => !known.has(fav.locationId));
    show([...temps, ...confirmed].filter((fav) => !removes.has(fav.locationId)));
  };

  const isOverridden = (locationId: string, press: number) =>
    (lastDone.get(locationId) ?? 0) > press;
  const drop = (locationId: string) => {
    confirmed = confirmed.filter((fav) => fav.locationId !== locationId);
  };

  return {
    /** 取り直した一覧に置き換える */
    replace(server: FavoriteLocation[]) {
      confirmed = server;
      update();
    },

    /** 取り直しの失敗で一覧を空にする。削除の答えを待つ行は、失敗したら戻せるよう残す */
    clear() {
      confirmed = confirmed.filter((fav) => removes.has(fav.locationId));
      show([]);
    },

    /** 追加を始める。答えが届いたら、返した関数を1回呼ぶ */
    startAdd({ locationId, coordinates }: FavoriteRequest, name: string) {
      const press = ++presses;
      // 同時に複数追加したとき、失敗した1件だけを消せるよう毎回別の id にする。
      // FavoriteTab は id を React の key に使うので、固定値だと key も衝突する（#152）
      const id = `temp-${++tempSeq}`;
      const row: FavoriteLocation = {
        id,
        locationId: locationId || id,
        name: name || coordinates?.name || '',
        latitude: coordinates?.lat || 0,
        longitude: coordinates?.lng || 0,
        createdAt: new Date().toISOString(),
      };
      const wasRemoving = removes.has(row.locationId);
      adds.set(id, { ...row, isPending: true });
      // 同じ地点の削除がまだ処理中でも、後から押した追加を優先する。
      // 残すと、サーバに登録済みの行が隠れたままになる（#217）
      removes.delete(row.locationId);
      update();

      return (outcome: AddOutcome) => {
        adds.delete(id);
        if (outcome.kind !== 'failed' && !isOverridden(outcome.locationId, press)) {
          const added = outcome.kind === 'added';
          if (added) lastDone.set(outcome.locationId, press);
          // 処理中の削除より先に着いた 409 は、そのあとの削除で消えるので足さない。
          // 足すときは、取り直しを待たずに押せて消せるよう、本当の locationId にする
          const isKnown = confirmed.some((fav) => fav.locationId === outcome.locationId);
          if ((added || !wasRemoving) && !isKnown) {
            confirmed = [{ ...row, locationId: outcome.locationId }, ...confirmed];
          }
        }
        update();
      };
    },

    /** 削除を始める。答えが届いたら、返した関数を1回呼ぶ */
    startRemove(locationId: string) {
      const press = ++presses;
      const wasAdding = [...adds.values()].some((fav) => fav.locationId === locationId);
      removes.set(locationId, press);
      update();

      return (outcome: RemoveOutcome) => {
        if (removes.get(locationId) === press) removes.delete(locationId);
        if (!isOverridden(locationId, press)) {
          if (outcome === 'removed') {
            lastDone.set(locationId, press);
            drop(locationId);
          }
          // 処理中の追加より先に着いた 404 は、そのあとの追加で登録されるので消さない
          if (outcome === 'missing' && !wasAdding) drop(locationId);
        }
        update();
      };
    },
  };
}

export type FavoriteList = ReturnType<typeof createFavoriteList>;
