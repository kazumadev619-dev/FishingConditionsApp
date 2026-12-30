'use client';

import { useEffect } from 'react';
import { ServerErrorScreen } from './ServerErrorScreen';

export default function AppError({ error }: { error: unknown }) {
  useEffect(() => {
    // Next.js は、既定の画面が受けた例外だけを window の error に流す。自前の画面では流れないので、
    // ここで流して instrumentation-client.ts の記録（window-error）を保つ
    reportError(error);
  }, [error]);

  return <ServerErrorScreen error={error} />;
}
