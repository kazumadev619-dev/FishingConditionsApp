import { ErrorNotice } from '@/components/molecules/ErrorNotice';
import { getFailureMessage } from '@/lib/utils/failureMessage';

/**
 * 想定外の例外を受けた画面の中身。3つのエラー画面（error.tsx、global-error.tsx、dashboard/error.tsx）で同じにする（ADR-015 の5節）。
 * 例外の文は出さない。クライアントで投げられた値は Error とは限らない（null もある）ので、digest は文字列のときだけ出す。
 */
export function ServerErrorScreen({ error }: { error: unknown }) {
  const digest = (error as { digest?: unknown } | null | undefined)?.digest;

  return (
    <div className="container mx-auto px-4 py-8 max-w-7xl">
      <ErrorNotice
        variant="page"
        message={getFailureMessage({ status: 500 }).message}
        reference={typeof digest === 'string' ? digest : undefined}
        referenceLabel="エラーID"
      />
    </div>
  );
}
