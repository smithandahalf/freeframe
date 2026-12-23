import { defineConfig, devices } from '@playwright/test'

/**
 * The players in WebKit (Safari's engine, which the Mac app runs on), against
 * the app built with NEXT_PUBLIC_PLAYER_HARNESS=1 and a test video. No
 * backend, no accounts: CI runs this on every PR (fork).
 */
export default defineConfig({
  testDir: './players',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // Just the quick looks, in Chrome, three times each: production's hls.js
  // set-up ('previous') beside the one with the frame guard.
  repeatEach: 3,
  retries: 0,
  projects: [
    { name: 'chromium-previous', use: { ...devices['Desktop Chrome'] }, testMatch: /frame-accuracy\.spec\.ts/, grep: /a quick look shows/, metadata: { engine: 'previous' } },
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testMatch: /frame-accuracy\.spec\.ts/, grep: /a quick look shows/ },
  ],
})
