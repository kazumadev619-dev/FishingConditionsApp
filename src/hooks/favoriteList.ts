import type { FavoriteLocation, FavoriteRequest } from '@/types/favorites';

// 楽観更新の一時行の id。一意でさえあればよいので連番で足りる
let tempSeq = 0;

/**
 * 画面に出すお気に入りの一覧。サーバーで確定した行と、答えを待っている操作を分けて持ち、
 * 変わるたびに2つから組み立てて渡す。
 *
 * 画面の一覧を直接書き換えると、取り直しで処理中の操作が消えたり（#217）、
 * 失敗した操作を巻き戻すときに別の操作まで戻ったりする（#152）。
 *
 * 続けて押した操作の答えは、サーバーが処理した順に届くとは限らない。ここでは順番を見分けず、
 * 使う側が答えのたびに一覧を取り直して、サーバーの状態に合わせる。
 */
export function createFavoriteList(show: (favorites: FavoriteLocation[]) => void) {
  let confirmed: FavoriteLocation[] = [];
  /** 一時行の id → 一時行。挿入順（古い順） */
  const adds = new Map<string, FavoriteLocation>();
  /** 削除を待っている locationId → 最後に押した削除の印 */
  const removes = new Map<string, symbol>();

  const update = () => {
    const shown = new Set(confirmed.map((fav) => fav.locationId));
    const temps: FavoriteLocation[] = [];
    // 一時行は新しい順に先頭へ。同じ地点は二重にしない（追加→削除→追加と続けて押したときも）。
    // ponytail: 港・座標での追加は一時行の locationId が仮なので、POST の確定後、答えが届く前に
    // 別の取り直しが返ると一瞬二重に見える。答えが届けば消える。
    for (const fav of [...adds.values()].reverse()) {
      if (shown.has(fav.locationId)) continue;
      shown.add(fav.locationId);
      temps.push(fav);
    }
    show([...temps, ...confirmed].filter((fav) => !removes.has(fav.locationId)));
  };

  return {
    /** 取り直した一覧に置き換える */
    replace(server: FavoriteLocation[]) {
      confirmed = server;
      update();
    },

    /**
     * 追加を始める。答えが届いたら、返した関数を1回呼ぶ。
     * 登録できたか、もう登録されていた（409）なら、その locationId を渡す
     */
    startAdd({ locationId, coordinates }: FavoriteRequest, name: string) {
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
      const earlierRemoves = new Map(removes);
      adds.set(id, { ...row, isPending: true });
      // 同じ地点の削除がまだ処理中でも、後から押した追加を優先する。
      // 残すと、サーバに登録済みの行が隠れたままになる（#217）
      removes.delete(row.locationId);
      update();

      return (registeredId?: string) => {
        adds.delete(id);
        // 港・座標からの追加は、答えで初めて場所が分かる。押す前からあった削除の印は、ここで消す。
        // 追加のあとに押した削除の印は残す
        if (registeredId && removes.get(registeredId) === earlierRemoves.get(registeredId)) {
          removes.delete(registeredId);
        }
        // 取り直しが失敗しても残るよう、本当の locationId で足しておく
        if (registeredId && !confirmed.some((fav) => fav.locationId === registeredId)) {
          confirmed = [{ ...row, locationId: registeredId }, ...confirmed];
        }
        update();
      };
    },

    /**
     * 削除を始める。答えが届いたら、登録が無くなったか（200 か 404）を、返した関数に1回渡す。
     * その場所で最後に押した操作のままなら true を返す（あとから追加や削除を押していれば false）
     */
    startRemove(locationId: string) {
      const mark = Symbol(locationId);
      removes.set(locationId, mark);
      update();

      return (isRemoved: boolean) => {
        // 削除→追加→削除と続けて押したとき、1回目の答えで2回目の印を消さない
        const isLatest = removes.get(locationId) === mark;
        if (isLatest) removes.delete(locationId);
        if (isRemoved) confirmed = confirmed.filter((fav) => fav.locationId !== locationId);
        update();
        return isLatest;
      };
    },
  };
}

export type FavoriteList = ReturnType<typeof createFavoriteList>;
