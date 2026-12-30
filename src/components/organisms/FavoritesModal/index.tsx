'use client';

import { useState } from 'react';
import { FavoriteTab } from '@/components/organisms/LocationSearchTabs';
import { useFavorites } from '@/components/providers/favorites-provider';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { ApiFailure } from '@/lib/api/apiRequest';
import type { FavoriteLocation } from '@/types/favorites';

interface FavoritesModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function FavoritesModal({ open, onOpenChange }: FavoritesModalProps) {
  const { favorites, isLoading, error, removeFavorite, refetch } = useFavorites();
  // 開閉しても残るここに置く。答えが届く前に閉じたときは、次に開いたときに出す（#583）。
  // 行の id（登録ごとに変わる）で覚える。登録し直した行に、前の登録の失敗を出さない
  const [removeFailures, setRemoveFailures] = useState<Partial<Record<string, ApiFailure>>>({});

  const handleRemove = async ({ id, locationId }: FavoriteLocation) => {
    setRemoveFailures((prev) => ({ ...prev, [id]: undefined }));
    const failure = await removeFavorite(locationId);
    if (failure) setRemoveFailures((prev) => ({ ...prev, [id]: failure }));
    else refetch();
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
          error={error}
          removeFailures={removeFailures}
          onRemove={handleRemove}
          onRefresh={refetch}
        />
      </DialogContent>
    </Dialog>
  );
}
