import { defineConfig, devices } from '@playwright/test'

/**
 * The review interface in the real web app (fork): Review, its panels and
 * the editorial workspaces, with the API answered from fixtures
 * (review/world.ts) and every version playing the 23.976 frame-numbered
 * clip. Chromium and WebKit. Screenshots land in review-shots/<browser>/.
 */
export default defineConfig({
  testDir: './review',
  workers: 1,
  retries: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  outputDir: 'test-results/review',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1440, height: 900 },
    colorScheme: 'dark',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
})
