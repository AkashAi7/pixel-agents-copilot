import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './factory',
  timeout: 30_000,
  workers: 1,
  reporter: 'list',
  outputDir: '../test-results/factory-ui',
  use: {
    baseURL: 'http://127.0.0.1:5197',
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    headless: true,
  },
  webServer: {
    command: 'npm --prefix webview-ui run dev -- --host 127.0.0.1 --port 5197 --strictPort',
    cwd: '..',
    url: 'http://127.0.0.1:5197',
    reuseExistingServer: !process.env.CI,
  },
});
