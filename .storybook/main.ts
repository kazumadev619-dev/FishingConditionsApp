import tailwindcss from '@tailwindcss/postcss';
import type { StorybookConfig } from '@storybook/nextjs-vite';

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.@(ts|tsx)'],
  framework: '@storybook/nextjs-vite',
  // 外部へ何も送らない。設定ファイルそのものが読めない失敗では、この設定は効かず、
  // npm script の --disable-telemetry だけが止める（更新の確認は --no-version-updates だけが止める）
  core: {
    disableTelemetry: true,
    disableWhatsNewNotifications: true,
  },
  // postcss.config.js は名前付き export（export const plugins）だけで、Vite は default export しか
  // 読まないため Tailwind が動かない。本番（Next）の設定は変えず、ここで同じプラグインを渡す
  viteFinal: (config) => ({
    ...config,
    // logger が読む @opentelemetry/api は、Next に同梱の Node 向けの版に差し替わり、__dirname を参照する。
    // ブラウザには無いので、値を渡さないと logger を使う部品が描画できない
    define: { ...config.define, __dirname: JSON.stringify('/') },
    css: { ...config.css, postcss: { plugins: [tailwindcss()] } },
  }),
};

export default config;
