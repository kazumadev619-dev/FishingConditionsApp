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

const isTooShort = (query: string) => query.length < 2;

/** 「見つかりませんでした」を出すか。打ってある言葉そのままの答えが届いていて、0件だったときだけ出す */
export function isSearchEmpty(
  query: string,
  answeredQuery: string | null,
  results: SearchResult[],
): boolean {
  return query === answeredQuery && results.length === 0;
}

/** React の外に出してあるのはテストのため（createFavoritesFetcher と同じ形） */
export function createLocationSearcher({
  setResults,
  setIsLoading,
  setError,
  setAnsweredQuery,
}: SearcherSetters) {
  let latest = 0;
  let isSearching = false;
  let isHidden = false;
  let heldAnswer: (() => void) | null = null;

  /**
   * 打つたびに、待たずに呼ぶ。1文字以下のあいだに届いた答えは出さずに預かる。
   * 捨てないのは、待ち時間のうちに同じ言葉へ戻すと、検索が呼び直されないため
   */
  const onType = (query: string) => {
    isHidden = isTooShort(query);
    setIsLoading(isSearching && !isHidden);
    if (!isHidden) heldAnswer?.();
  };

  const search = async (query: string) => {
    // 検索が重なったら、最後に始めたものだけを反映する
    const seq = ++latest;
    isSearching = !isTooShort(query);
    heldAnswer = null;
    setIsLoading(isSearching && !isHidden);
    setError(null);
    setAnsweredQuery(null);
    if (!isSearching) {
      setResults([]);
      return;
    }

    const answer = (show: () => void) => {
      if (seq !== latest) return;
      heldAnswer = () => {
        heldAnswer = null;
        isSearching = false;
        setIsLoading(false);
        show();
      };
      if (!isHidden) heldAnswer();
    };

    try {
      const response = await fetch(`/api/locations/search?q=${encodeURIComponent(query)}`);

      if (!response.ok) {
        throw new Error(await searchErrorMessage(response));
      }

      const data = await response.json();
      const found: SearchResult[] = data.data || [];
      answer(() => {
        setResults(found);
        setAnsweredQuery(query);
      });
    } catch (err) {
      logger.error({ err }, 'Location search error');
      answer(() => {
        setError(err instanceof Error ? err.message : '検索中にエラーが発生しました');
        setResults([]);
      });
    }
  };

  return { onType, search };
}

export function useLocationSearch(query: string) {
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answeredQuery, setAnsweredQuery] = useState<string | null>(null);
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [{ onType, search }] = useState(() =>
    createLocationSearcher({ setResults, setIsLoading, setError, setAnsweredQuery }),
  );

  // debounce処理（300ms）
  useEffect(() => {
    onType(query);
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 300);

    return () => clearTimeout(timer);
  }, [query, onType]);

  // 検索実行
  useEffect(() => {
    search(debouncedQuery);
  }, [debouncedQuery, search]);

  return { results, isLoading, error, isEmpty: isSearchEmpty(query, answeredQuery, results) };
}
