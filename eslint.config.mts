import js from '@eslint/js';
import eslintPluginNext from '@next/eslint-plugin-next';
import eslintPluginReactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import vitest from '@vitest/eslint-plugin';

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
