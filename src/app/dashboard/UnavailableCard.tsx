'use client';

import { useRouter } from 'next/navigation';
import { ErrorNotice } from '@/components/molecules/ErrorNotice';

/** page.tsx が受けた失敗を、ページ全体に出す画面。再試行はサーバーの描画をやり直す */
export function UnavailableCard({ message, canRetry }: { message: string; canRetry: boolean }) {
  const router = useRouter();

  return (
    <div className="container mx-auto px-4 py-8 max-w-7xl">
      <ErrorNotice
        variant="page"
        message={message}
        onRetry={canRetry ? () => router.refresh() : undefined}
      />
    </div>
  );
}
