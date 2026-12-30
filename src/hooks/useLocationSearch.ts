// src/hooks/useLocationSearch.ts
'use client';

import { useEffect, useState } from 'react';
import { type ApiFailure, requestApi } from '@/lib/api/apiRequest';
import { logger } from '@/lib/logger';
import { getFailureMessage } from '@/lib/utils/failureMessage';

export interface SearchResult {
  place_id: string;
  formatted_address: string;
  name: string;
  latitude: number;
  longitude: number;
}

interface SearcherSetters {
  setResults: (results: SearchResult[]) => void;
  setIsLoading: (isLoading: boolean) => void;
  setError: (error: ApiFailure | null) => void;
  /** 届いた答え（失敗を含む）がどの言葉のものか。検索中は null */
  setAnsweredQuery: (query: string | null) => void;
}

const isTooShort = (query: string) => query.trim().length < 2;

interface SearchState {
  results: SearchResult[];
  isLoading: boolean;
  error: ApiFailure | null;
  answeredQuery: string | null;
}

/** 画面に出すもの。1文字以下のあいだは何も出さない（答えは state に残るので、約0.3秒のうちに同じ言葉へ戻せばそのまま出る） */
export function visibleSearch(
  query: string,
  { results, isLoading, error, answeredQuery }: SearchState,
) {
  if (isTooShort(query)) return { results: [], isLoading: false, error: null, isEmpty: false };
  // 失敗と0件は、打ってある言葉の答えのときだけ出す（打ち直したら、次の検索を待たずに隠す）
  const isAnswer = query === answeredQuery;
  return {
    results,
    isLoading,
    error: isAnswer ? error : null,
    isEmpty: isAnswer && !error && results.length === 0,
  };
}

/** 200 でも場所の一覧が無い応答は、0件ではなく 500 と同じ失敗にする */
function brokenAnswer(): ApiFailure {
  logger.error({ url: '/api/locations/search' }, 'Location search response had no list');
  const { message, canRetry } = getFailureMessage({ status: 500 });
  return { message, canRetry, errors: [] };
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

    const result = await requestApi<{ data?: SearchResult[] } | null | undefined>(
      `/api/locations/search?${new URLSearchParams({ q: query })}`,
    );
    if (seq !== latest || result.kind === 'aborted') return;

    setIsLoading(false);
    setAnsweredQuery(query);
    const places = result.kind === 'success' ? result.data?.data : undefined;
    if (Array.isArray(places)) {
      setResults(places);
      return;
    }
    setResults([]);
    setError(result.kind === 'failure' ? result.failure : brokenAnswer());
  };
}

export function useLocationSearch(query: string) {
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<ApiFailure | null>(null);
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

  return {
    ...visibleSearch(query, { results, isLoading, error, answeredQuery }),
    retry: () => search(debouncedQuery),
  };
}
