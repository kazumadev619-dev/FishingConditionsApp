import { CircleAlert } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

// 失敗が影響する範囲の近くに出す（#583 の 39-1）。3つの形は置き場所の違いだけで、中身は同じ
const layouts = {
  /** 押したボタンの近く */
  action: 'p-3 text-sm',
  /** 1つの部品の中 */
  section: 'rounded-md border border-destructive/40 p-4 text-sm',
  /** ページ全体 */
  page: 'rounded-lg border border-destructive/40 bg-card p-8 text-center',
};

/**
 * 失敗の文と、あれば問い合わせ番号と「再試行」を出す。失敗の種類（type・ステータス）は知らない。
 * 入力欄の下は、今のフォーム（verify-email）の role="alert" と aria-describedby で足りるので扱わない。
 */
export function ErrorNotice({
  variant,
  message,
  reference,
  onRetry,
  className,
}: {
  variant: keyof typeof layouts;
  message: string;
  reference?: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div role="alert" className={cn('grid grid-cols-1 gap-2', layouts[variant], className)}>
      <p
        className={cn(
          'flex items-start gap-2 text-destructive',
          variant === 'page' && 'justify-center',
        )}
      >
        {/* 色だけで失敗を示さないための印。読み上げでは文だけを読む */}
        <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span className="min-w-0 break-words">{message}</span>
      </p>
      {reference && (
        <p className="text-xs text-muted-foreground break-all">
          お問い合わせ番号: <code className="font-mono">{reference}</code>
        </p>
      )}
      {onRetry && (
        <div className={variant === 'page' ? 'mt-2 flex justify-center' : undefined}>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            再試行
          </Button>
        </div>
      )}
    </div>
  );
}
