import { expect, test, type Page } from '@playwright/test'

/**
 * Paused on a soft first segment (fork): it's replaced by a sharp one, on the
 * same frame, with nothing else shown on the way. The ladder's rungs are 64
 * and 32 lines; every frame shows its number.
 */
const START = 72
const MID = (START + 0.5) / 24

/** The clip's segments are 2 KB. hls.js weighs what it measures by size and
 *  time (at least 1 ms for each 100 KB), so on a quick machine all of them
 *  together were too little to count: it kept the slow connection remembered
 *  below and Auto stayed on the low rung. So each is padded to 250 KB (an MP4
 *  `free` box, which players skip), nearer a real one, and the rungs say they
 *  need little enough for Auto to settle on the sharp one. */
const PAD = 250_000
async function lightRungs(page: Page) {
  await page.route('**/master.m3u8*', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, body: (await res.text()).replace('BANDWIDTH=220000', 'BANDWIDTH=30000').replace('BANDWIDTH=66000', 'BANDWIDTH=15000') })
  })
  await page.route('**/*.m4s*', async (route) => {
    const res = await route.fetch()
    const free = Buffer.alloc(PAD)
    free.writeUInt32BE(PAD, 0)
    free.write('free', 4, 'latin1')
    const body = Buffer.concat([await res.body(), free])
    await route.fulfill({ response: res, headers: { ...res.headers(), 'content-length': String(body.length) }, body })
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

test('left as it was, the paused picture stays soft (what this is for)', async ({ page, browserName }) => {
  const got = await open(page, false)
  console.log(`SHARP [${browserName}] off: ${JSON.stringify(got)}`)
  expect(got.height).toBe(32)
})

for (let k = 0; k < 40; k++) test(`${k} ` + 'paused on a soft picture: sharpened on the same frame, nothing else shown', async ({ page, browserName }) => {
  const got = await open(page, true)
  console.log(`SHARP [${browserName}] on: ${JSON.stringify(got)}`)
  const png = (await page.locator('[data-testid="video-0"]').screenshot()).toString('base64')
  console.log(`SHARP [${browserName}] screenshot ${png.length} bytes`)
  expect(got.height).toBe(64)
  expect(got.seen.map((s) => Number(s.split('@')[0])).filter((n) => n !== START)).toEqual([])
  expect(Math.floor(got.time * 24)).toBe(START)
  expect(Math.abs(got.time - MID)).toBeLessThan(0.002)
})

test('Play pressed as it sharpens: it plays straight on', async ({ page }) => {
  await lightRungs(page)
  for (const ms of [0, 120, 160, 200, 260, 350]) {
    await page.addInitScript(() => {
      localStorage.setItem('ff-hls-bandwidth', JSON.stringify({ bps: 28_000, at: Date.now() }))
    })
    await page.goto(`/harness/playback?rate=24&start=${START}&sharp=1`)
    const moved = await page.evaluate(
      ({ ms }) =>
        new Promise<number>((resolve) => {
          const wait = () => {
            const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')
            if (!v || v.readyState < 2 || v.seeking) return requestAnimationFrame(wait)
            setTimeout(() => {
              const from = v.currentTime
              void v.play()
              setTimeout(() => resolve(v.currentTime - from), 1200)
            }, ms)
          }
          wait()
        }),
      { ms },
    )
    expect(moved, `played ${moved.toFixed(2)} s in 1.2 s, pressed ${ms} ms after opening`).toBeGreaterThan(0.6)
  }
})
