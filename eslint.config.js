import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
  },
  {
    // 约定：以 _ 开头表示「有意不使用」的入参/解构占位（TS 的 noUnusedParameters 本就豁免 _ 前缀）。
    // 这里只把同名约定落到 lint 规则上，规则本身仍是 error。
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      }],
    },
  },
  {
    // 报价模块的表单草稿用「服务器数据到达时同步」模式：对话框打开/数据到达
    // 时重置编辑状态，由显式变化驱动，不是级联渲染（见 QuoteMetaDialog/QuotePresentationPanel）。
    files: ['src/components/quote/*.{ts,tsx}'],
    rules: {
      'react-hooks/set-state-in-effect': 'off',
    },
  },
])
