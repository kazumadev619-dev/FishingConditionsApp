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

export function useLocationSearch(query: string) {
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [debouncedQuery, setDebouncedQuery] = useState('');

  // debounce処理（300ms）
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 300);

    return () => clearTimeout(timer);
  }, [query]);

  // 検索実行
  useEffect(() => {
    const searchLocations = async () => {
      if (debouncedQuery.length < 2) {
        setResults([]);
        setError(null);
        return;
      }

      setIsLoading(true);
      setError(null);

      try {
        const response = await fetch(
          `/api/locations/search?q=${encodeURIComponent(debouncedQuery)}`,
        );

        if (!response.ok) {
          throw new Error(await searchErrorMessage(response));
        }

        const data = await response.json();
        setResults(data.data || []);
      } catch (err) {
        logger.error({ err }, 'Location search error');
        setError(err instanceof Error ? err.message : '検索中にエラーが発生しました');
        setResults([]);
      } finally {
        setIsLoading(false);
      }
    };

    searchLocations();
  }, [debouncedQuery]);

  return { results, isLoading, error };
}
