import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  target: 'es2022',
  // The SDK is a peer dep - consumers supply it at runtime. Only used for
  // type-checking during development via tsconfig paths.
  external: ['@westyx-nexus/sdk-vue'],
  outExtension({ format }) {
    return format === 'esm' ? { js: '.js', dts: '.d.ts' } : { js: '.cjs', dts: '.d.cts' };
  },
});
