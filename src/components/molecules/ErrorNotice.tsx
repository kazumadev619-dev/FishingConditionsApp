import { CircleAlert } from 'lucide-react';
import { useId } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

// 失敗が影響する範囲の近くに出す（#583 の 39-1）。3つの形は置き場所の違いだけで、中身は同じ。
// 形ごとの違いは、ここだけにある
const variantStyles = {
  /** 押したボタンの近く */
  action: {
    root: 'p-3 text-sm',
    message: 'text-destructive',
    retry: 'justify-self-start',
  },
  /** 1つの部品の中。形と塗りは FavoriteTab・PortSelectionTab と同じ */
  section: {
    root: 'rounded-lg bg-destructive/10 p-3 text-sm',
    // 塗った背景の上の赤い文字は、ダークで 4.5 に届かない。section だけ文を foreground にする
    message: 'text-foreground',
    retry: 'justify-self-start',
  },
  /** ページ全体 */
  page: {
    root: 'rounded-lg border border-destructive/40 bg-card p-8 text-center',
    message: 'justify-center text-destructive',
    retry: 'mt-2 justify-self-center',
  },
} as const;

export type ErrorNoticeVariant = keyof typeof variantStyles;

export interface ErrorNoticeProps {
  variant: ErrorNoticeVariant;
  message: string;
  reference?: string;
  /** 番号の呼び名。Next.js の digest を出すエラー画面は「エラーID」にする（ADR-015 の5節） */
  referenceLabel?: string;
  onRetry?: () => void;
  className?: string;
}

/**
 * 失敗の文と、あれば問い合わせ番号と「再試行」を出す。失敗の種類（type・ステータス）は知らない。
 * 入力欄の下は、今のフォーム（verify-email）の role="alert" と aria-describedby で足りるので扱わない。
 */
export function ErrorNotice({
  variant,
  message,
  reference,
  referenceLabel = 'お問い合わせ番号',
  onRetry,
  className,
}: ErrorNoticeProps) {
  const messageId = useId();
  const styles = variantStyles[variant];

  return (
    <div className={cn('grid grid-cols-1 gap-2', styles.root, className)}>
      {/* 読み上げで割り込むのは文だけ。番号とボタンは含めない */}
      <p id={messageId} role="alert" className={cn('flex items-start gap-2', styles.message)}>
        {/* 色だけで失敗を示さないための印。lucide が aria-hidden を付ける */}
        <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
        <span className="min-w-0 break-words">{message}</span>
      </p>
      {reference && (
        <p className="text-xs text-muted-foreground break-all">
          {referenceLabel}: <code className="font-mono">{reference}</code>
        </p>
      )}
      {onRetry && (
        // 何の再試行かを、文と結ぶ
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={styles.retry}
          aria-describedby={messageId}
          onClick={onRetry}
        >
          再試行
        </Button>
      )}
    </div>
  );
}
