import { expect, test, type Page } from '@playwright/test'

/**
 * Paused on a soft first segment (fork): it's replaced by a sharp one, on the
 * same frame, with nothing else shown on the way. The ladder's rungs are 64
 * and 32 lines; every frame shows its number.
 */
const START = 72
const MID = (START + 0.5) / 24

/** The clip's segments are 2 KB, too small to measure a connection by (hls.js
 *  counts at least 50 ms for each, so Auto stayed on the low rung as often as
 *  not). The rungs say they need less, and it settles on the sharp one. */
async function lightRungs(page: Page) {
  await page.route('**/master.m3u8*', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, body: (await res.text()).replace('BANDWIDTH=220000', 'BANDWIDTH=30000').replace('BANDWIDTH=66000', 'BANDWIDTH=15000') })
  })
}

async function open(page: Page, sharp: boolean) {
  await lightRungs(page)
  // A slow connection remembered, so Auto opens on the low rung.
  await page.addInitScript(() => {
    localStorage.setItem('ff-hls-bandwidth', JSON.stringify({ bps: 28_000, at: Date.now() }))
  })
  await page.goto(`/harness/playback?rate=24&start=${START}${sharp ? '&sharp=1' : ''}`)
  // Every picture from the first on, until it has been still a while.
  return page.evaluate(
    () =>
      new Promise<{ seen: string[]; height: number; time: number; first: number; sharpAt: number | null }>((resolve) => {
        const c = document.createElement('canvas')
        c.width = 384
        c.height = 64
        const g = c.getContext('2d', { willReadFrequently: true })!
        const seen: string[] = []
        const t0 = performance.now()
        let first = 0
        let sharpAt: number | null = null
        const tick = () => {
          const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')
          if (v && v.readyState >= 2 && (first || !v.seeking)) {
            g.drawImage(v, 0, 0, 384, 64)
            const px = g.getImageData(0, 24, 384, 1).data
            let n = 0
            for (let b = 0; b < 12; b++) if (px[Math.floor((b + 0.5) * 32) * 4] > 128) n |= 1 << b
            const row = `${n}@${v.videoHeight}`
            if (first || n) {
              if (!first) first = performance.now()
              if (seen[seen.length - 1] !== row) seen.push(row)
              if (v.videoHeight === 64 && sharpAt === null) sharpAt = performance.now() - first
            }
          }
          if (performance.now() - t0 > 5000 && v) resolve({ seen, height: v.videoHeight, time: v.currentTime, first: first - t0, sharpAt })
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
  )
}

for (const slow of [1, 6]) {
  test(`why: slowed ${slow}x`, async ({ page }) => {
    test.setTimeout(900_000)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow })
    let miss = 0
    for (let i = 0; i < 30; i++) {
      const got = await open(page, true)
      if (got.height !== 64) {
        miss++
        if (miss <= 4) {
          const log = await page.evaluate(() => (window as unknown as { __sharp?: string[] }).__sharp ?? [])
          console.log(`MISS ${JSON.stringify(got)}\n    ${log.join('\n    ')}`)
        }
      } else if (i === 0) {
        const log = await page.evaluate(() => (window as unknown as { __sharp?: string[] }).__sharp ?? [])
        console.log(`HIT ${JSON.stringify(got)}\n    ${log.join('\n    ')}`)
      }
    }
    console.log(`WHY slowed ${slow}x: ${miss} of 30 missed`)
  })
}
