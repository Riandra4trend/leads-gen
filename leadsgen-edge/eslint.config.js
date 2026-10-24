import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', '.wrangler', 'worker-configuration.d.ts', 'node_modules']),
  {
    files: ['**/*.{ts,mts,js}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: { ecmaVersion: 2023, globals: globals.serviceworker },
  },
  {
    files: ['src/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: ['node:*'] }] },
  },
  {
    files: ['scripts/**/*.{ts,mts}', 'vitest.config.ts', 'eslint.config.js'],
    languageOptions: { globals: globals.node },
  },
])
