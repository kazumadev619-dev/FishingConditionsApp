import js from '@eslint/js';
import eslintPluginNext from '@next/eslint-plugin-next';
import eslintPluginReactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import vitest from '@vitest/eslint-plugin';

const NO_DIRECT_FETCH_MESSAGE =
  'fetch を直接呼ばない。画面から自分たちの API を呼ぶときは requestApi（src/lib/api/apiRequest.ts）を使う';

export default [
  // グローバルignore設定
  {
    ignores: [
      '**/build/',
      '**/bin/',
      '**/dist/',
      '**/obj/',
      '**/out/',
      '**/.next/',
      '**/node_modules/',
      '**/.claude/worktrees/',
      '**/.stryker-tmp/',
    ],
  },

  // JavaScript/CommonJS configuration
  {
    files: ['**/*.{js,mjs,cjs}'],
    name: 'eslint/recommended-javascript',
    rules: js.configs.recommended.rules,
  },

  // TypeScript configuration (TypeScriptファイルにのみ適用)
  {
    files: ['**/*.{ts,mts,cts,tsx}'],
    name: 'eslint/recommended-typescript',
    ...js.configs.recommended,
  },
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: ['**/*.{ts,mts,cts,tsx}'],
  })),

  {
    files: ['**/*.{jsx,tsx}'],
    name: 'react/hooks/recommended',
    plugins: {
      'react-hooks': eslintPluginReactHooks,
    },
    rules: eslintPluginReactHooks.configs.recommended.rules,
  },

  // Next.js configuration (Next.js関連ファイルに適用)
  {
    files: ['**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    name: 'next/core-web-vitals',
    plugins: {
      '@next/next': eslintPluginNext,
    },
    rules: {
      ...eslintPluginNext.configs.recommended.rules,
      ...eslintPluginNext.configs['core-web-vitals'].rules,
    },
  },

  // Project config files (ESM)
  {
    files: ['postcss.config.js', 'next.config.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        process: 'readonly',
      },
    },
  },

  // Project custom rules (TypeScriptファイルのみ)
  {
    files: ['**/*.{ts,mts,cts,tsx}'],
    name: 'project-custom',
    rules: {
      '@typescript-eslint/no-empty-object-type': 'off',
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  // API のルート: 本文は readBodyWithin で読む
  {
    files: ['src/app/api/**/*.ts', 'src/app/**/route.ts'],
    ignores: ['**/*.test.ts'],
    name: 'project-api-request-body',
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'CallExpression[callee.property.name=/^(json|formData|text|arrayBuffer|blob|bytes)$/]:not([callee.object.name=/res(ponse)?$/i])',
          message:
            'API のルートで本文を直接読まない。上限つきの readBodyWithin（src/lib/requestBody.ts）で読む',
        },
      ],
    },
  },
  // 画面のコード: fetch を直接呼ばず requestApi を使う
  {
    files: [
      'src/components/**/*.{ts,tsx}',
      'src/hooks/**/*.{ts,tsx}',
      'src/app/**/*.{ts,tsx}',
      'src/instrumentation-client.ts',
      'src/lib/clientErrors.ts',
    ],
    ignores: [
      '**/*.test.{ts,tsx}',
      // サーバーで動くもの（'use client' はファイル名で見分けられないので、名前で並べる）
      'src/app/api/**',
      'src/app/**/route.ts',
      'src/app/layout.tsx',
      'src/app/page.tsx',
      'src/app/dashboard/page.tsx',
      'src/app/dashboard/loading.tsx',
      'src/app/dashboard/resolveLocation.ts',
      'src/app/auth/check-email/page.tsx',
      'src/app/auth/verification-success/page.tsx',
      'src/app/auth/verify-email/page.tsx',
      // 今ある直接の呼び出し（この規則だけの例外。増やさない）
      'src/hooks/useFavoritesFetch.ts',
      'src/hooks/useFavoritesOptimistic.ts',
      'src/hooks/useLocationSearch.ts',
      'src/hooks/usePortsData.ts',
    ],
    name: 'project-no-direct-fetch',
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'fetch',
          message: NO_DIRECT_FETCH_MESSAGE,
        },
      ],
      'no-restricted-properties': [
        'error',
        ...['window', 'globalThis', 'self'].map((object) => ({
          object,
          property: 'fetch',
          message: NO_DIRECT_FETCH_MESSAGE,
        })),
      ],
    },
  },
  // テストファイル: .skip・.only・スナップショットを禁止する
  {
    files: ['**/*.test.{ts,tsx}'],
    name: 'project-test-files',
    plugins: { vitest },
    rules: {
      'vitest/no-disabled-tests': 'error',
      'vitest/no-focused-tests': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.property.name='toMatchSnapshot']",
          message: 'スナップショットテストは使わない。期待値を明示する（testing-policy）',
        },
      ],
    },
  },
];
