import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 20000,
    pool: 'forks',
    // Bound database fixtures and native worker processes on high-core workstations.
    maxWorkers: 4,
  },
});
