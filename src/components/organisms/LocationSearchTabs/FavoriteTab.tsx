'use client';

import { Loader2, MapPin, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { ErrorNotice } from '@/components/molecules/ErrorNotice';
import { ScrollArea } from '@/components/ui/scroll-area';
import type { ApiFailure } from '@/lib/api/apiRequest';
import type { FavoriteLocation } from '@/types/favorites';

interface FavoriteTabProps {
  favorites: FavoriteLocation[];
  isLoading: boolean;
  /** 一度でも読み込めたか。読み込めていれば、失敗の文の下に前の一覧も出す */
  hasLoaded: boolean;
  error: ApiFailure | null;
  /** 削除の失敗。locationId ごと */
  removeFailures?: Partial<Record<string, ApiFailure>>;
  onRemove: (location: FavoriteLocation) => Promise<void>;
  onRefresh: () => void;
}

export function FavoriteTab({
  favorites,
  isLoading,
  hasLoaded,
  error,
  removeFailures = {},
  onRemove,
  onRefresh,
}: FavoriteTabProps) {
  const router = useRouter();
  const [removingId, setRemovingId] = useState<string | null>(null);

  const handleLocationClick = useCallback(
    (location: FavoriteLocation) => {
      // locationId で dashboard に遷移
      router.push(`/dashboard?locationId=${location.locationId}`);
    },
    [router],
  );

  const handleRemove = useCallback(
    async (e: React.MouseEvent, location: FavoriteLocation) => {
      e.stopPropagation();

      setRemovingId(location.locationId);
      await onRemove(location);
      setRemovingId(null);
    },
    [onRemove],
  );

  // ローディング状態
  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const notice = error && (
    <ErrorNotice
      variant="section"
      className="mb-2"
      message={error.message}
      reference={error.reference}
      onRetry={error.canRetry ? onRefresh : undefined}
    />
  );
  // 一度も読み込めていない間は、追加した場所だけが並んで全部に見えないよう、一覧を出さない
  if (error && !hasLoaded) return notice;

  // 空状態
  if (favorites.length === 0) {
    return (
      <>
        {notice}
        <div className="text-center py-8 text-sm text-muted-foreground">
          お気に入りはまだありません
        </div>
      </>
    );
  }

  return (
    <>
      {notice}
      <ScrollArea className="h-[400px]">
        <div className="space-y-2">
          {favorites.map((location) => {
            const failure = removeFailures[location.locationId];
            return (
              <div key={location.id}>
                <button
                  type="button"
                  // 追加の答えが届くまでは、場所の ID が分からないことがある。押せず、消せないようにする
                  disabled={location.isPending}
                  onClick={() => handleLocationClick(location)}
                  className="w-full flex items-start justify-between gap-2 rounded-lg border p-3 text-left hover:bg-muted transition-colors disabled:opacity-50"
                >
                  <div className="flex items-start gap-2 flex-1 min-w-0">
                    <MapPin className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="font-medium text-sm truncate">{location.name}</div>
                      {(location.prefecture || location.region) && (
                        <div className="text-xs text-muted-foreground truncate">
                          {[location.prefecture, location.region].filter(Boolean).join(' ')}
                        </div>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => handleRemove(e, location)}
                    disabled={location.isPending || removingId === location.locationId}
                    className="p-1 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors disabled:opacity-50"
                    aria-label="お気に入りから削除"
                  >
                    {removingId === location.locationId ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Trash2 className="h-4 w-4" />
                    )}
                  </button>
                </button>
                {failure && (
                  <ErrorNotice
                    variant="action"
                    message={failure.message}
                    reference={failure.reference}
                    onRetry={failure.canRetry ? () => onRemove(location) : undefined}
                  />
                )}
              </div>
            );
          })}
        </div>
      </ScrollArea>
    </>
  );
}
