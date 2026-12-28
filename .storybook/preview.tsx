import type { Preview } from '@storybook/nextjs-vite';
import { type ReactNode, useEffect } from 'react';
// Tailwind とデザイントークン。アプリと同じ CSS を読む
import '../src/app/globals.css';

type ThemeMode = 'light' | 'dark' | 'side-by-side';

function ThemeFrame({ theme, children }: { theme: ThemeMode; children: ReactNode }) {
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    return () => {
      document.documentElement.classList.remove('dark');
    };
  }, [theme]);

  if (theme === 'side-by-side') {
    return (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-border bg-background p-6 text-foreground">
          <p className="mb-3 text-label text-muted-foreground">Light</p>
          {children}
        </div>
        <div className="dark rounded-lg border border-border bg-background p-6 text-foreground">
          <p className="mb-3 text-label text-muted-foreground">Dark</p>
          {children}
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

const preview: Preview = {
  globalTypes: {
    theme: {
      description: '表示テーマ',
      toolbar: {
        title: 'Theme',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
          { value: 'side-by-side', title: 'Light & Dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: {
    theme: 'light',
  },
  decorators: [
    (Story, context) => {
      const theme = (context.globals.theme as ThemeMode | undefined) ?? 'light';
      return (
        <ThemeFrame theme={theme}>
          <Story />
        </ThemeFrame>
      );
    },
  ],
};

export default preview;
