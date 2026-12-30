'use client';

import { useState } from 'react';
import { FavoriteTab } from '@/components/organisms/LocationSearchTabs';
import { useFavorites } from '@/components/providers/favorites-provider';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { ApiFailure } from '@/lib/api/apiRequest';
import type { FavoriteLocation } from '@/types/favorites';

type RemoveFailures = Partial<Record<string, ApiFailure>>;

/** 一覧に出ていない場所の失敗を捨てる。登録し直した行に、前の登録の失敗を出さない */
export function dropUnlisted(failures: RemoveFailures, favorites: FavoriteLocation[]) {
  const listed = new Set(favorites.map((fav) => fav.locationId));
  return Object.fromEntries(Object.entries(failures).filter(([id]) => listed.has(id)));
}

interface FavoritesModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function FavoritesModal({ open, onOpenChange }: FavoritesModalProps) {
  const { favorites, isLoading, hasLoaded, error, removeFavorite, refetch } = useFavorites();
  // 開閉しても残るここに置く。答えが届く前に閉じたときは、次に開いたときに出す（#583）。
  // 行の id は、追加した直後の取り直しで変わるので、locationId で覚える
  const [removeFailures, setRemoveFailures] = useState<RemoveFailures>({});

  // 一覧が変わるたびに、出ていない場所の失敗を捨てる。
  // 削除を押し直したときも、答えを待つ間は一覧から消えるので、ここで前の失敗が消える
  const [prevFavorites, setPrevFavorites] = useState(favorites);
  if (favorites !== prevFavorites) {
    setPrevFavorites(favorites);
    setRemoveFailures(dropUnlisted(removeFailures, favorites));
  }

  const handleRemove = async ({ locationId }: FavoriteLocation) => {
    const failure = await removeFavorite(locationId);
    if (failure) setRemoveFailures((prev) => ({ ...prev, [locationId]: failure }));
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) setRemoveFailures({});
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>お気に入り</DialogTitle>
        </DialogHeader>
        <FavoriteTab
          favorites={favorites}
          isLoading={isLoading}
          hasLoaded={hasLoaded}
          error={error}
          removeFailures={removeFailures}
          onRemove={handleRemove}
          onRefresh={refetch}
        />
      </DialogContent>
    </Dialog>
  );
}
