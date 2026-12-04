import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';

// Run with --config from the repository root, which ESLint then uses as the base path.
export default [
  { ignores: ['dist/', 'coverage/', 'data/'] },
  js.configs.recommended,
  ...svelte.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
  {
    // The UI, and browser tests whose callbacks run inside the page.
    files: ['src/ui/**', 'tests/e2e/**'],
    languageOptions: { globals: { ...globals.browser } },
  },
];
