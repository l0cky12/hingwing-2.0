import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.{ts,tsx}', 'apps/*/test/**/*.test.{ts,tsx}', 'scripts/*.test.ts'],
    globalSetup: ['scripts/temp-root.ts'],
    setupFiles: ['scripts/temp-check.ts'],
    // A busy machine makes any test several times slower, so vitest's 5 s and 1 s defaults fail tests that are only waiting their turn.
    testTimeout: 30_000,
    expect: { poll: { timeout: 10_000 } }
  }
})
