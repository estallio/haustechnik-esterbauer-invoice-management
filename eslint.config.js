import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// TypeScript (apps/api, apps/pdf, packages/shared) is linted with typescript-eslint (syntax-based rules, no type
// information). typescript-eslint needs the classic TypeScript compiler API, which TypeScript 7 no longer ships:
// the root devDependency `typescript@~6.0` is only used by the linter; type checking stays on TypeScript 7
// (`pnpm typecheck` in each package).
const tsFiles = ['apps/api/**/*.ts', 'apps/pdf/**/*.ts', 'packages/shared/**/*.ts'];

export default [
  { ignores: ['**/dist', '**/coverage', '**/node_modules', 'apps/web/src/pdf/images'] },
  js.configs.recommended,
  {
    files: ['**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'no-unused-vars': [
        'error',
        { args: 'none', varsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },
  ...tseslint.configs.recommended.map((config) => ({ ...config, files: tsFiles })),
  {
    files: tsFiles,
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { args: 'none', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },
  {
    // Tests: `any` for loosely typed MCP/JSON results is fine.
    files: ['apps/*/test/**/*.ts', 'packages/shared/src/**/*.test.ts'],
    rules: { '@typescript-eslint/no-explicit-any': 'warn' },
  },
];
