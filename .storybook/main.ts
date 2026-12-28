import tailwindcss from '@tailwindcss/postcss';
import type { StorybookConfig } from '@storybook/nextjs-vite';

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.@(ts|tsx)'],
  framework: '@storybook/nextjs-vite',
  // 外部へ何も送らない。npm script の --disable-telemetry / --no-version-updates と二重にしている
  core: {
    disableTelemetry: true,
    enableCrashReports: false,
    disableWhatsNewNotifications: true,
  },
  // postcss.config.js は名前付き export（export const plugins）だけで、Vite は default export しか
  // 読まないため Tailwind が動かない。本番（Next）の設定は変えず、ここで同じプラグインを渡す
  viteFinal: (config) => ({
    ...config,
    css: { ...config.css, postcss: { plugins: [tailwindcss()] } },
  }),
};

export default config;
