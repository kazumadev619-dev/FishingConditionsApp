'use client';

import { useEffect } from 'react';
import { reportClientError } from '@/lib/clientErrors';
import { ServerErrorScreen } from '../ServerErrorScreen';

export default function DashboardError({ error }: { error: unknown }) {
  useEffect(() => {
    reportClientError(error, 'dashboard-error');
  }, [error]);

  return <ServerErrorScreen error={error} />;
}
