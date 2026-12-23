import { defineConfig, devices } from '@playwright/test'

/**
 * The players in WebKit (Safari's engine, which the Mac app runs on), against
 * the app built with NEXT_PUBLIC_PLAYER_HARNESS=1 and a test video. No
 * backend, no accounts: CI runs this on every PR (fork).
 */
export default defineConfig({
  testDir: './players',
  workers: 1,
  retries: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    // Preview branch only: the same accuracy tests on hls.js in WebKit, as it
    // was and with the frame guard, to compare with Safari's own player.
    { name: 'webkit-previous', use: { ...devices['Desktop Safari'] }, testMatch: /frame-accuracy\.spec\.ts/, metadata: { engine: 'previous' }, retries: 0 },
    { name: 'webkit-guarded', use: { ...devices['Desktop Safari'] }, testMatch: /frame-accuracy\.spec\.ts/, metadata: { engine: 'guarded' }, retries: 0 },
    // Chrome too (fork): the universal playhead's frame accuracy in both engines.
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testMatch: /(playhead|panel-keys|rates|frame-accuracy|pause-accuracy|switching)\.spec\.ts/ },
  ],
})
