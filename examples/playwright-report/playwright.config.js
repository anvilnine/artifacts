import { defineConfig } from 'playwright/test';

export default defineConfig({
  testDir: 'tests',
  reporter: [['line'], ['html', { open: 'never' }]],
  use: {
    baseURL: new URL('shop/', import.meta.url).href,
    viewport: { width: 960, height: 600 },
    screenshot: 'on',
    trace: 'off',
  },
});
