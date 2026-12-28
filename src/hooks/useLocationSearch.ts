// src/hooks/useLocationSearch.ts
'use client';

import { useEffect, useState } from 'react';
import { ApiErrorType } from '@/lib/api/types';
import { logger } from '@/lib/logger';

export interface SearchResult {
  place_id: string;
  formatted_address: string;
  name: string;
  latitude: number;
  longitude: number;
}

/** 失敗した応答から、画面に出す文言を決める */
export async function searchErrorMessage(response: Response): Promise<string> {
  if (response.status === 401) return 'ログインが必要です';
  const body = await response.json().catch(() => null);
  const hasMessage = typeof body?.error === 'string' && body.error.trim() !== '';
  return body?.code === ApiErrorType.RATE_LIMITED && hasMessage ? body.error : '検索に失敗しました';
}

interface SearcherSetters {
  setResults: (results: SearchResult[]) => void;
  setIsLoading: (isLoading: boolean) => void;
  setError: (error: string | null) => void;
  /** 表示中の答えがどの言葉のものか。検索中とエラーのときは null */
  setAnsweredQuery: (query: string | null) => void;
}

const isTooShort = (query: string) => query.trim().length < 2;

interface SearchState {
  results: SearchResult[];
  isLoading: boolean;
  error: string | null;
  answeredQuery: string | null;
}

/** 画面に出すもの。1文字以下のあいだは何も出さない（答えは state に残るので、約0.3秒のうちに同じ言葉へ戻せばそのまま出る） */
export function visibleSearch(
  query: string,
  { results, isLoading, error, answeredQuery }: SearchState,
) {
  if (isTooShort(query)) return { results: [], isLoading: false, error: null, isEmpty: false };
  return { results, isLoading, error, isEmpty: query === answeredQuery && results.length === 0 };
}

/** React の外に出してあるのはテストのため（createFavoritesFetcher と同じ形） */
export function createLocationSearcher({
  setResults,
  setIsLoading,
  setError,
  setAnsweredQuery,
}: SearcherSetters) {
  let latest = 0;

  return async (query: string) => {
    // 検索が重なったら、最後に始めたものだけを反映する
    const seq = ++latest;
    setIsLoading(!isTooShort(query));
    setError(null);
    setAnsweredQuery(null);
    if (isTooShort(query)) {
      setResults([]);
      return;
    }

    try {
      const response = await fetch(`/api/locations/search?q=${encodeURIComponent(query)}`);

      if (!response.ok) {
        throw new Error(await searchErrorMessage(response));
      }

      const data = await response.json();
      if (seq !== latest) return;
      setResults(data.data || []);
      setAnsweredQuery(query);
    } catch (err) {
      logger.error({ err }, 'Location search error');
      if (seq !== latest) return;
      setError(err instanceof Error ? err.message : '検索中にエラーが発生しました');
      setResults([]);
    } finally {
      if (seq === latest) setIsLoading(false);
    }
  };
}

export function useLocationSearch(query: string) {
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answeredQuery, setAnsweredQuery] = useState<string | null>(null);
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [search] = useState(() =>
    createLocationSearcher({ setResults, setIsLoading, setError, setAnsweredQuery }),
  );

  // debounce処理（300ms）
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 300);

    return () => clearTimeout(timer);
  }, [query]);

  // 検索実行
  useEffect(() => {
    search(debouncedQuery);
  }, [debouncedQuery, search]);

  return visibleSearch(query, { results, isLoading, error, answeredQuery });
}
