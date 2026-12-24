'use client';

import { useRouter } from 'next/navigation';

/** /dashboard の「一時的に利用できません」の画面。error.tsx と ApiUnavailable が使う */
export function UnavailableCard({
  digest,
  message = 'データの取得に失敗しました。サーバー側の一時的な問題の可能性があります。しばらく待ってから再試行してください。',
  onRetry,
}: {
  digest?: string;
  message?: string;
  onRetry: () => void;
}) {
  return (
    <div className="container mx-auto px-4 py-8 max-w-7xl">
      <div className="bg-card rounded-lg border p-8 text-center">
        <h2 className="text-title mb-4">一時的に利用できません</h2>
        <p className="text-muted-foreground mb-6">{message}</p>
        {digest && (
          <p className="text-sm text-muted-foreground mb-6">
            エラーID: <code className="font-mono">{digest}</code>
          </p>
        )}
        <button
          type="button"
          onClick={onRetry}
          className="px-6 py-3 bg-primary text-primary-foreground rounded-md font-bold hover:brightness-94 transition-all"
        >
          再試行
        </button>
      </div>
    </div>
  );
}

/** page.tsx が上流の障害か DB 障害を受けたときの画面。再試行はサーバーの描画をやり直す */
export function ApiUnavailable({ message }: { message?: string }) {
  const router = useRouter();
  return <UnavailableCard message={message} onRetry={() => router.refresh()} />;
}
