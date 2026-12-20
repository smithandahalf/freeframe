import { defineConfig, devices } from '@playwright/test'

/**
 * The Live Room against a real MediaMTX (fork): the room view on
 * /harness/live (the app built with NEXT_PUBLIC_PLAYER_HARNESS=1), its
 * WHIP and WHEP requests passed to MediaMTX on :8889, Chrome's fake camera
 * and microphone. Byte counters come from the real connections.
 */
export default defineConfig({
  testDir: './live-room',
  workers: 1,
  retries: 1,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        permissions: ['camera', 'microphone'],
        launchOptions: {
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            '--autoplay-policy=no-user-gesture-required',
            // Real local addresses in candidates, not mDNS names.
            '--disable-features=WebRtcHideLocalIpsWithMdns',
          ],
        },
      },
    },
  ],
})
