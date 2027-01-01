import { ErrorNotice } from '@/components/molecules/ErrorNotice';
import { getFailureMessage } from '@/lib/utils/failureMessage';

const SERVER_ERROR_MESSAGE = getFailureMessage({ status: 500 }).message;

// クライアントで投げられた値は Error とは限らない（null もある）ので、digest は文字列のときだけ取り出す。空文字は無いものとして扱う
function extractDigest(error: unknown): string | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'digest' in error &&
    typeof error.digest === 'string'
  ) {
    return error.digest || undefined;
  }
  return undefined;
}

/**
 * 想定外の例外を受けた画面の中身。3つのエラー画面（error.tsx、global-error.tsx、dashboard/error.tsx）で同じにする（ADR-015 の5節）。
 * 例外の文は出さない。
 */
export function ServerErrorScreen({ error }: { error: unknown }) {
  return (
    <div className="container mx-auto px-4 py-8 max-w-7xl">
      <ErrorNotice
        variant="page"
        message={SERVER_ERROR_MESSAGE}
        reference={extractDigest(error)}
        referenceLabel="エラーID"
      />
    </div>
  );
}
