'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { reportClientError } from '@/lib/clientErrors';
import { ServerErrorScreen } from '../ServerErrorScreen';

export default function DashboardError({ error, reset }: { error: unknown; reset: () => void }) {
  const query = useSearchParams().toString();
  const [failedQuery] = useState(query);

  useEffect(() => {
    reportClientError(error, 'dashboard-error');
  }, [error]);

  // 地点の切り替えは /dashboard のクエリだけが変わる。Next.js はパスが変わらないとエラー画面を外さないので、
  // クエリが失敗したときから変わったら、自分で外す。切り替えた先も失敗すると、この部品は新しく作り直される
  useEffect(() => {
    if (query !== failedQuery) reset();
  }, [query, failedQuery, reset]);

  return <ServerErrorScreen error={error} />;
}
