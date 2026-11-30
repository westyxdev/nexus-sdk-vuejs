import { defineConfig } from 'vitest/config';
import pkg from '../package.json' with { type: 'json' };

export default defineConfig({
  define: {
    __NEXUS_SDK_VERSION__: JSON.stringify(pkg.version),
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // src/bridge is the vendored targeting store, measured in the repository
      // where it is written.
      include: ['src/**'],
      exclude: ['src/bridge/**', 'src/index.ts', 'src/**/*.test.ts'],
      reporter: ['text', 'lcov'],
      // Ratchets, not targets: they exist so a change cannot quietly lower what
      // is already proven. Raise them when the measured figure moves up.
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
    },
  },
});
