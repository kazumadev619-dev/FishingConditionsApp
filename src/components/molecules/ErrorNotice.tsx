import { CircleAlert } from 'lucide-react';
import { useId } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

// 失敗が影響する範囲の近くに出す（#583 の 39-1）。3つの形は置き場所の違いだけで、中身は同じ
const layouts = {
  /** 押したボタンの近く */
  action: 'p-3 text-sm',
  /** 1つの部品の中。形と塗りは FavoriteTab・PortSelectionTab と同じ */
  section: 'rounded-lg bg-destructive/10 p-3 text-sm',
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
}: {
  variant: keyof typeof layouts;
  message: string;
  reference?: string;
  onRetry?: () => void;
}) {
  const messageId = useId();
  return (
    <div className={cn('grid grid-cols-1 gap-2', layouts[variant])}>
      {/* 読み上げで割り込むのは文だけ。番号とボタンは含めない */}
      <p
        id={messageId}
        role="alert"
        className={cn(
          'flex items-start gap-2',
          // 塗った背景の上の赤い文字は、ダークで 4.5 に届かない。section だけ文を foreground にする
          variant === 'section' ? 'text-foreground' : 'text-destructive',
          variant === 'page' && 'justify-center',
        )}
      >
        {/* 色だけで失敗を示さないための印。lucide が aria-hidden を付ける */}
        <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
        <span className="min-w-0 break-words">{message}</span>
      </p>
      {reference && (
        <p className="text-xs text-muted-foreground break-all">
          お問い合わせ番号: <code className="font-mono">{reference}</code>
        </p>
      )}
      {onRetry && (
        <div className={variant === 'page' ? 'mt-2 flex justify-center' : undefined}>
          {/* 何の再試行かを、文と結ぶ */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-describedby={messageId}
            onClick={onRetry}
          >
            再試行
          </Button>
        </div>
      )}
    </div>
  );
}
