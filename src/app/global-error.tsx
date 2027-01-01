'use client';

import { useEffect } from 'react';
import './globals.css';
import { ServerErrorScreen } from './ServerErrorScreen';

/** root layout が壊れたときの画面。root layout の代わりに出るので、html・body・CSS・題名を自分で持つ */
export default function GlobalError({ error }: { error: unknown }) {
  useEffect(() => {
    // error.tsx と同じ理由で、window の error に流す。本番では、これで記録が1件になる
    reportError(error);
  }, [error]);

  return (
    <html lang="ja">
      {/* アプリのフォントは root layout が読み込むので、ここには無い。端末のフォントを使う */}
      <body className="font-[family-name:system-ui,sans-serif]">
        <title>Fishing Conditions App</title>
        <ServerErrorScreen error={error} />
      </body>
    </html>
  );
}
