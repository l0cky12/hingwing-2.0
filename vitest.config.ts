import { defineConfig } from 'vitest/config'

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['packages/*/test/**/*.test.{ts,tsx}', 'apps/*/test/**/*.test.{ts,tsx}', 'scripts/*.test.ts'],
    globalSetup: ['scripts/temp-root.ts'],
    setupFiles: ['scripts/temp-check.ts']
  }
})
