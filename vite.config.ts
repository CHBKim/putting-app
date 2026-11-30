import { defineConfig } from 'vite';

// base './' so the build works under https://<user>.github.io/<repo>/
export default defineConfig({
  base: './',
  test: { environment: 'node', testTimeout: 60000 },
} as any);
