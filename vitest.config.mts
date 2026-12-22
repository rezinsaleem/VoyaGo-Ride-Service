import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Sets test env vars before any module (and so src/config/env.ts) loads.
    setupFiles: ['test/setup.ts'],
    // Integration tests share one MongoDB database: run files one at a time.
    fileParallelism: false,
    hookTimeout: 30_000,
  },
});
