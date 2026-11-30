import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'coverage/**',
      'eslint.config.js',
      'openfeature/dist/**',
      'openfeature/node_modules/**',
      'openfeature/coverage/**',
      // Generated from ../SDK/internal and digest-checked; fixed where they are
      // written, not here.
      'src/core/**',
      'openfeature/src/bridge/**',
    ],
  },
  js.configs.recommended,
  // The tests are inside the linter's and the type-checker's scope on purpose: a
  // suite excluded from them is where a spec keeps asserting against a signature
  // that no longer exists.
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-definitions': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/no-unnecessary-type-parameters': 'off',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // The OpenFeature interfaces fix parameter lists the provider does not use
      // in every method; an underscore is the declaration that it is deliberate.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      'no-console': 'error',
    },
  },
  {
    // The build and verification scripts are ES modules run by node, outside every
    // tsconfig, so the typed rules have no program to consult here.
    files: ['scripts/**/*.mjs'],
    extends: [js.configs.recommended, tseslint.configs.disableTypeChecked],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { console: 'readonly', process: 'readonly' },
    },
    // These scripts report to a CI log; that is their entire output.
    rules: { 'no-console': 'off' },
  },
  {
    files: ['test/**/*.ts', 'openfeature/**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      'no-console': 'off',
    },
  },
);
