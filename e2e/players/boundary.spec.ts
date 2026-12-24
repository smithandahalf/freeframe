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

type State = { time: number; pic: number[]; clock: string; buffered: string; rs: number; seeking: boolean; seeks: string }
async function state(page: Page): Promise<State> {
  const pic: number[] = []
  for (let i = 0; i < 4; i++) pic.push(await shown(page))
  const clock = await page.getByTestId('player-time').innerText()
  return video(page).evaluate(
    (v: HTMLVideoElement, [pic, clock]) => ({
      time: Math.round(v.currentTime * 24 * 1000) / 1000,
      pic: pic as number[],
      clock: clock as string,
      buffered: [...Array(v.buffered.length).keys()].map((i) => `${v.buffered.start(i).toFixed(4)}-${v.buffered.end(i).toFixed(4)}`).join(' '),
      rs: v.readyState,
      seeking: v.seeking,
      seeks: ((window as unknown as { __log?: string[] }).__log ?? []).slice(-8).join(' '),
    }),
    [pic, clock] as [number[], string],
  )
}

for (const soon of [true, false]) {
  test(`lost: a step ${soon ? 'right after' : 'well after'} a seek`, async ({ page, browserName }) => {
    test.setTimeout(1_500_000)
    const c = CASES.find((x) => x.rate === '24')!
    await page.addInitScript(() => {
      sessionStorage.clear()
      const log: string[] = []
      ;(window as unknown as { __log: string[] }).__log = log
      const say = (m: string) => log.push(`${Math.round(performance.now())} ${m}`)
      const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!
      Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
        configurable: true,
        get: d.get,
        set(this: HTMLMediaElement, t: number) {
          const was = d.get!.call(this)
          const seeking = this.seeking
          d.set!.call(this, t)
          say(`SET ${(t * 24).toFixed(2)} was ${(was * 24).toFixed(2)} seeking ${seeking} reads ${(d.get!.call(this) * 24).toFixed(2)}`)
        },
      })
      window.addEventListener('keydown', (e) => say(`KEY ${e.code} focus ${document.activeElement?.tagName} prevented ${e.defaultPrevented}`), true)
      for (const e of ['seeking', 'seeked', 'loadedmetadata', 'canplay', 'durationchange', 'emptied']) {
        document.addEventListener(e, (ev) => say(`${e}@${((ev.target as HTMLVideoElement).currentTime * 24).toFixed(2)}`), true)
      }
    })
    const bad: string[] = []
    const runs = 60
    let steps = 0
    for (let i = 0; i < runs; i++) {
      await open(page, c)
      await page.mouse.click(4, 4)
      await page.evaluate((t) => (window as unknown as { __seekTo: (t: number) => void }).__seekTo(t), mid(c, 46))
      if (!soon) await at(page, c, 46)
      let want = 46
      for (let k = 0; k < 6; k++) {
        await page.evaluate((w) => (window as unknown as { __log: string[] }).__log.push(`-- press for ${w}`), want + 1)
        await page.keyboard.press('Period')
        want++
        steps++
        if (!soon) await page.waitForTimeout(150)
      }
      await page.waitForTimeout(600)
      const got = await video(page).evaluate((v: HTMLVideoElement) => Math.floor(v.currentTime * 24 + 1e-6))
      if (got !== want) bad.push(`run ${i}: at ${got}, wanted ${want}\n      ${(await page.evaluate(() => (window as unknown as { __log: string[] }).__log)).slice(-45).join('\n      ')}`)
    }
    console.log(`LOST [${browserName}] ${soon ? 'right after' : 'well after'}: ${bad.length} of ${runs} runs (${steps} steps)\n    ${bad.slice(0, 4).join('\n    ')}`)
  })
}
