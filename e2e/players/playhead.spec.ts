import { expect, test, type Page } from '@playwright/test'

/**
 * Universal playhead (fork): the frame actually on screen, read from the
 * picture itself (each frame of the test clip shows its number in binary),
 * not the time the player reports. 23.976 (24000/1001), 2 s segments, a
 * keyframe every 48 frames.
 */
const NUM = 24000
const DEN = 1001
const mid = (frame: number) => ((frame + 0.5) * DEN) / NUM

async function ready(page: Page) {
  await page.goto('/harness/players')
  const video = page.getByTestId('frames').locator('video.w-full')
  await expect(video).toBeVisible()
  await video.evaluate((v: HTMLVideoElement) => new Promise((r) => (v.readyState >= 2 ? r(null) : v.addEventListener('loadeddata', () => r(null), { once: true }))))
  return video
}

/** Seek through the player as a tool does, then read the frame on screen. */
async function shownAfterSeek(page: Page, t: number): Promise<number> {
  return page.evaluate(async (time) => {
    const w = window as unknown as { __frames: () => { seek: (t: number) => void; video: () => HTMLVideoElement | null } }
    const p = w.__frames()
    const v = p.video()!
    await new Promise<void>((resolve) => {
      v.addEventListener('seeked', () => resolve(), { once: true })
      p.seek(time)
    })
    return readFrame(v)

    async function readFrame(video: HTMLVideoElement): Promise<number> {
      // Two paints after seeking, so what's drawn is what's shown.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const c = document.createElement('canvas')
      c.width = 384
      c.height = 64
      const g = c.getContext('2d')!
      g.drawImage(video, 0, 0, 384, 64)
      let n = 0
      for (let b = 0; b < 12; b++) {
        const px = g.getImageData(Math.floor(((b + 0.5) * 384) / 12), 24, 1, 1).data
        if (px[0] > 128) n |= 1 << b
      }
      return n
    }
  }, t)
}

async function shownNow(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="frames"] video')!
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const c = document.createElement('canvas')
    c.width = 384
    c.height = 64
    const g = c.getContext('2d')!
    g.drawImage(v, 0, 0, 384, 64)
    let n = 0
    for (let b = 0; b < 12; b++) {
      const px = g.getImageData(Math.floor(((b + 0.5) * 384) / 12), 24, 1, 1).data
      if (px[0] > 128) n |= 1 << b
    }
    return n
  })
}

test('seeking to a frame’s middle shows that frame, across segment and keyframe edges', async ({ page }) => {
  await ready(page)
  const frames = [4, 5, 46, 47, 48, 49, 95, 96, 97, 142, 143, 144, 191, 192, 193]
  const shown: number[] = []
  for (const f of frames) shown.push(await shownAfterSeek(page, mid(f)))
  const offset = shown[0] - frames[0]
  test.info().annotations.push({ type: 'frame offset', description: String(offset) })
  // Every frame lands exactly, the same distance from its number (a constant
  // the clip's encoding sets, the same for every player of it).
  expect(shown.map((s, i) => s - frames[i])).toEqual(frames.map(() => offset))
  expect(Math.abs(offset)).toBeLessThanOrEqual(2)
})

test('the frame comes back exactly after a refresh, paused', async ({ page }) => {
  await ready(page)
  await page.evaluate(() => window.sessionStorage.clear())
  const before = await shownAfterSeek(page, mid(137))
  await page.reload()
  const video = await ready(page)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 10000 }).toBeGreaterThan(5)
  await expect.poll(() => shownNow(page), { timeout: 10000 }).toBe(before)
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
})

test('leaving while it plays keeps the frame it was on, not a second-old note', async ({ page }) => {
  await ready(page)
  await page.evaluate(() => window.sessionStorage.clear())
  const video = page.getByTestId('frames').locator('video.w-full')
  await video.evaluate((v: HTMLVideoElement) => { v.muted = true; v.currentTime = 1; return v.play() })
  await page.waitForTimeout(1700)
  // Leave at once, noting where it was the moment it left.
  const left = await page.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="frames"] video')!
    const t = v.currentTime
    window.location.reload()
    return t
  })
  const back = await ready(page)
  await expect.poll(() => back.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 10000 }).toBeGreaterThan(1.5)
  const restored = await back.evaluate((v: HTMLVideoElement) => v.currentTime)
  // Within a couple of frames of where it left (a once-a-second note could be 24 off).
  expect(Math.abs(restored - left)).toBeLessThan(3 / 23.976)
})
