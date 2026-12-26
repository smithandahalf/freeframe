import { expect, test, type Page } from '@playwright/test'

/**
 * The Review player at each frame rate (fork), in Chromium and WebKit: the
 * real VideoPlayer on /harness/rates, a clip per rate whose frames show their
 * own number (12 bands, bit b in band b), the version's rate from its file
 * details and its start timecode from the API (answered here). The frame on
 * screen is read from the picture, never from the time the player reports.
 */

// Each test steps a hundred-odd frames, each awaited: more than the default.
test.describe.configure({ timeout: 150_000 })

type Case = { rate: string; num: number; den: number; tb: number; start: string; df?: boolean; frames: number }
const CASES: Case[] = [
  { rate: '23.976', num: 24000, den: 1001, tb: 24, start: '00:59:59:00', frames: 95 },
  // The film: true 24.000, an hour in.
  { rate: '24', num: 24, den: 1, tb: 24, start: '01:59:59:00', frames: 96 },
  { rate: '25', num: 25, den: 1, tb: 25, start: '00:59:59:00', frames: 100 },
  // Drop-frame, starting just before a minute: ;00 and ;01 are skipped.
  { rate: '29.97', num: 30000, den: 1001, tb: 30, start: '00:00:59;20', df: true, frames: 119 },
  { rate: '30', num: 30, den: 1, tb: 30, start: '00:59:59:00', frames: 120 },
  { rate: '59.94', num: 60000, den: 1001, tb: 60, start: '00:00:59;50', df: true, frames: 239 },
  { rate: '60', num: 60, den: 1, tb: 60, start: '00:59:59:00', frames: 240 },
]

const mid = (c: Case, frame: number) => ((frame + 0.5) * c.den) / c.num

/** Timecode n frames after the start, as an NLE writes it. */
function tcAfter(c: Case, n: number): string {
  const [hh, mm, ss, ff] = c.start.split(/[:;]/).map(Number)
  const two = (v: number) => String(v).padStart(2, '0')
  if (!c.df) {
    const f = ((hh * 60 + mm) * 60 + ss) * c.tb + ff + n
    const s = Math.floor(f / c.tb)
    return `${two(Math.floor(s / 3600) % 24)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}:${two(f % c.tb)}`
  }
  // Drop-frame: label each frame by counting labels forward, skipping the
  // dropped ones (0–1 at 29.97, 0–3 at 59.94) at minutes not divisible by 10.
  const drop = c.tb === 60 ? 4 : 2
  let [h, m, s, f] = [hh, mm, ss, ff]
  for (let i = 0; i < n; i++) {
    f++
    if (f === c.tb) { f = 0; s++ }
    if (s === 60) { s = 0; m++ }
    if (m === 60) { m = 0; h++ }
    if (s === 0 && f < drop && m % 10 !== 0) f = drop
  }
  return `${two(h)}:${two(m)}:${two(s)};${two(f)}`
}

async function answerApi(page: Page) {
  await page.route('http://localhost:8000/**', (route) => {
    const m = /\/assets\/h\/versions\/v-r(\w+)\/timecode/.exec(route.request().url())
    if (m) {
      const c = CASES.find((x) => x.rate.replace('.', '') === m[1])!
      return route.fulfill({ json: { start_tc: c.start, fps: c.num / c.den, drop_frame: !!c.df, sync_offset: 0 } })
    }
    return route.fulfill({ status: 404, json: { detail: 'Not in this test' } })
  })
}

const video = (page: Page) => page.locator('[data-testid="rate-player"] video')

async function open(page: Page, c: Case) {
  await answerApi(page)
  await page.goto(`/harness/rates?rate=${c.rate}`)
  await ready(page, c)
}

/** Switched to another version (the rate buttons): its own picture and
 *  timecode are up. A switch keeps the place in time, so it lands on
 *  whichever frame that is at the new rate: returns that frame, once the
 *  picture, the element's time and the display all name it. */
async function switched(page: Page, c: Case): Promise<number> {
  await ready(page, c)
  await page.mouse.click(4, 4)
  let n = -1
  await expect(async () => {
    n = await shown(page)
    const t = await video(page).evaluate((v: HTMLVideoElement) => v.currentTime)
    expect(Math.floor((t * c.num) / c.den + 1e-6)).toBe(n)
    await expect(page.getByTestId('player-time')).toHaveText(tcAfter(c, n), { timeout: 500 })
  }).toPass({ timeout: 15_000 })
  return n
}

async function ready(page: Page, c: Case) {
  await expect(page.locator(`[data-testid="rate-player"][data-rate="${c.rate}"]`)).toBeVisible()
  await expect(video(page)).toBeAttached()
  await video(page).evaluate((v: HTMLVideoElement) => new Promise((r) => (v.readyState >= 2 ? r(null) : v.addEventListener('loadeddata', () => r(null), { once: true }))))
  // The timecode answer has arrived: the display counts from the start.
  await expect(page.getByTestId('player-time')).toHaveText(/^\d\d:\d\d:\d\d[:;]\d\d$/)
}

/** The frame on screen once the picture settles (read until two reads agree). */
async function shown(page: Page): Promise<number> {
  return video(page).evaluate(async (v: HTMLVideoElement) => {
    const vf = v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }
    if (vf.requestVideoFrameCallback) {
      await Promise.race([new Promise<void>((r) => vf.requestVideoFrameCallback!(() => r())), new Promise((r) => setTimeout(r, 400))])
    }
    const c = document.createElement('canvas')
    c.width = 384
    c.height = 64
    const g = c.getContext('2d')!
    const read = () => {
      g.drawImage(v, 0, 0, 384, 64)
      let n = 0
      for (let b = 0; b < 12; b++) if (g.getImageData(Math.floor(((b + 0.5) * 384) / 12), 24, 1, 1).data[0] > 128) n |= 1 << b
      return n
    }
    let prev = -1
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 50))
      const n = read()
      if (n === prev) return n
      prev = n
    }
    return prev
  })
}

/** Press a key n times, each once the step before has landed. */
async function press(page: Page, key: string, n: number) {
  for (let i = 0; i < n; i++) {
    const before = await video(page).evaluate((v: HTMLVideoElement) => v.currentTime)
    await page.keyboard.press(key)
    await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 5000 }).not.toBe(before)
  }
}

/** Where the picture, the element's time and the time display all agree. */
async function at(page: Page, c: Case, frame: number) {
  await expect.poll(() => shown(page)).toBe(frame)
  // The element's time is inside that frame, at this rate's frame length.
  const t = await video(page).evaluate((v: HTMLVideoElement) => v.currentTime)
  expect(Math.floor((t * c.num) / c.den + 1e-6)).toBe(frame)
  await expect(page.getByTestId('player-time')).toHaveText(tcAfter(c, frame))
}

for (const c of CASES) {
  test(`${c.rate}: frame steps, timecode and the playhead are exact`, async ({ page }) => {
    await open(page, c)
    await page.mouse.click(4, 4) // keys to the page, not a control
    await at(page, c, 0)

    // . and → forward, , and ← back: one frame each, at this rate.
    await press(page, 'Period', 10)
    await at(page, c, 10)
    await press(page, 'ArrowRight', 3)
    await at(page, c, 13)
    await press(page, 'Comma', 2)
    await press(page, 'ArrowLeft', 1)
    await at(page, c, 10)

    // A run of steps is that many frames: no drift, none lost or doubled.
    await press(page, 'Period', 30)
    await at(page, c, 40)

    // Scrubbing (a seek) lands on a frame, and the display names it.
    for (const f of [c.frames - 1, Math.floor(c.frames / 2) + 1, 3]) {
      await page.evaluate((t) => (window as unknown as { __seekTo: (t: number) => void }).__seekTo(t), mid(c, f))
      await at(page, c, f)
    }
    // Clicking the timeline anywhere: whatever frame it shows, the display
    // names that frame.
    const bar = page.locator('[data-testid="rate-player"] .cursor-pointer.touch-none').first()
    const box = (await bar.boundingBox())!
    await page.mouse.click(box.x + box.width * 0.63, box.y + box.height / 2)
    const n = await shown(page)
    await expect(page.getByTestId('player-time')).toHaveText(tcAfter(c, n))

    // Stepping stops at the last frame.
    await page.evaluate((t) => (window as unknown as { __seekTo: (t: number) => void }).__seekTo(t), mid(c, c.frames - 2))
    await at(page, c, c.frames - 2)
    await page.keyboard.press('Period')
    await expect.poll(() => shown(page)).toBe(c.frames - 1)
    await page.keyboard.press('Period')
    await page.waitForTimeout(300)
    expect(await shown(page)).toBe(c.frames - 1)

    // The playhead is kept as this frame: a reload opens on it.
    await page.evaluate((t) => (window as unknown as { __seekTo: (t: number) => void }).__seekTo(t), mid(c, 21))
    await at(page, c, 21)
    await page.waitForTimeout(600)
    await page.reload()
    await ready(page, c)
    await expect.poll(() => shown(page)).toBe(21)
  })
}

test('versions at different rates: each steps at its own', async ({ page }) => {
  const c24 = CASES.find((c) => c.rate === '24')!
  const c23 = CASES.find((c) => c.rate === '23.976')!
  const c25 = CASES.find((c) => c.rate === '25')!
  await open(page, c24)
  await page.mouse.click(4, 4)
  await at(page, c24, 0) // opened and settled before the keys
  await press(page, 'Period', 48)
  await at(page, c24, 48)
  // Another version at 23.976: the same frame numbers and timecode, at
  // different times; each step is one 23.976 frame.
  await page.getByTestId('rate-23.976').click()
  let n = await switched(page, c23)
  await press(page, 'Period', 10)
  await at(page, c23, n + 10)
  await press(page, 'Comma', 4)
  await at(page, c23, n + 6)
  // And at 25.
  await page.getByTestId('rate-25').click()
  n = await switched(page, c25)
  await press(page, 'Period', 10)
  await at(page, c25, n + 10)
  // Back to 24: true 24 again, frame for frame.
  await page.getByTestId('rate-24').click()
  n = await switched(page, c24)
  await press(page, 'Comma', 5)
  await at(page, c24, n - 5)
})

/** Quick steps right behind a seek: WebKit can lose the seek asked for just
 *  as the one before it finishes (lib/keep-seeks), which ended a frame short
 *  about once in 20 of these on a Mac. */
test('quick steps: none is lost', async ({ page }) => {
  test.setTimeout(300_000)
  const c = CASES.find((x) => x.rate === '24')!
  await page.addInitScript(() => sessionStorage.clear())
  const lost: string[] = []
  for (let i = 0; i < 60; i++) {
    await open(page, c)
    await page.mouse.click(4, 4)
    await page.evaluate((t) => (window as unknown as { __seekTo: (t: number) => void }).__seekTo(t), mid(c, 46))
    for (let k = 0; k < 6; k++) await page.keyboard.press('Period')
    await page.waitForTimeout(500)
    const got = await video(page).evaluate((v: HTMLVideoElement) => Math.floor(v.currentTime * 24 + 1e-6))
    if (got !== 52) lost.push(`run ${i}: ${got}`)
  }
  expect(lost).toEqual([])
  await at(page, c, 52)
})
