'use client';

import { useEffect } from 'react';
import { reportClientError } from '@/lib/clientErrors';
import { UnavailableCard } from './UnavailableCard';

export default function DashboardError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    reportClientError(error, 'dashboard-error');
  }, [error]);

  return <UnavailableCard digest={error.digest} onRetry={retry} />;
}
