import { defineConfig } from 'vitest/config';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  define: {
    __NEXUS_SDK_VERSION__: JSON.stringify(pkg.version),
  },
  test: {
    environment: 'jsdom',
    globals: false,
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // src/core is the vendored client, measured in the repository where it is
      // written; measuring it again here would report one gap in four places.
      include: ['src/**'],
      exclude: ['src/core/**', 'src/index.ts'],
      reporter: ['text', 'lcov'],
      // Ratchets, not targets: they exist so a change cannot quietly lower what
      // is already proven. Raise them when the measured figure moves up.
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
    },
  },
});
