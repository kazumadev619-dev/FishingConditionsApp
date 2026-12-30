// src/hooks/usePortsData.ts
'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { type ApiFailure, requestApi } from '@/lib/api/apiRequest';

export interface Port {
  id: string;
  name: string;
  prefecture_code: string;
  prefecture_name: string | null;
  port_code: string;
  latitude: number | null;
  longitude: number | null;
}

export interface Prefecture {
  code: string;
  name: string;
}

export interface PortsState {
  ports: Port[];
  isLoading: boolean;
  error: ApiFailure | null;
}

/** React の外に出してあるのはテストのため（jsdom を入れずに state の遷移を確かめる） */
export async function loadPorts(show: (state: PortsState) => void) {
  show({ ports: [], isLoading: true, error: null });

  const result = await requestApi<{ ports?: Port[] }>('/api/ports');
  if (result.kind === 'aborted') return;

  if (result.kind === 'failure') {
    show({ ports: [], isLoading: false, error: result.failure });
    return;
  }
  show({ ports: result.data?.ports ?? [], isLoading: false, error: null });
}

export function usePortsData() {
  const [{ ports: allPorts, isLoading, error }, setState] = useState<PortsState>({
    ports: [],
    isLoading: false,
    error: null,
  });
  const retry = useCallback(() => loadPorts(setState), []);

  useEffect(() => {
    retry();
  }, [retry]);

  const prefectures = useMemo<Prefecture[]>(() => {
    const prefMap = new Map<string, string>();

    allPorts.forEach((port) => {
      if (!prefMap.has(port.prefecture_code) && port.prefecture_name) {
        prefMap.set(port.prefecture_code, port.prefecture_name);
      }
    });

    return Array.from(prefMap.entries())
      .map(([code, name]) => ({ code, name }))
      .sort((a, b) => parseInt(a.code, 10) - parseInt(b.code, 10));
  }, [allPorts]);

  return { allPorts, prefectures, isLoading, error, retry };
}
