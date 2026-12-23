import { expect, test, type Page } from '@playwright/test'

/**
 * Switching between tools keeps the place (fork): one tool's player taken
 * down and another's put up, playing or paused, quickly or not. In Safari's
 * engine a visit to Transcript could put the next tool at the head of the
 * film.
 */
const FPS = 24000 / 1001
const KEY = 'ff:playhead:harness:tools'
type W = {
  __tool: (t: string | null) => void
  __player: () => { seek: (t: number, play?: boolean) => void; video: () => HTMLVideoElement | null } | null
  __teardown: string[]
}

async function open(page: Page, at: number | null) {
  await page.addInitScript(
    ({ key, frame }) => {
      if (frame !== null && !sessionStorage.getItem(key)) sessionStorage.setItem(key, JSON.stringify({ frame, num: 24000, den: 1001, at: 1 }))
    },
    { key: KEY, frame: at },
  )
  await page.goto('/harness/players?tools')
  await expect.poll(() => page.evaluate(() => typeof (window as unknown as W).__tool)).toBe('function')
}
const go = (page: Page, tool: string) => page.evaluate((t) => (window as unknown as W).__tool(t), tool)
const now = (page: Page) => page.evaluate(() => (window as unknown as W).__player()?.video()?.currentTime ?? -1)
const saved = (page: Page) => page.evaluate((k) => (JSON.parse(sessionStorage.getItem(k) ?? 'null') as { frame: number } | null)?.frame ?? -1, KEY)
const loaded = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => {
      const v = (window as unknown as W).__player()?.video()
      return !!v && v.readyState >= 2 && !v.seeking
    }))
    .toBe(true)

test('visiting tool after tool, paused, leaves the place alone, however soon it’s left', async ({ page }) => {
  await open(page, 100)
  const wrong: string[] = []
  const waits = [0, 20, 60, 100, 150, 200, 250, 300, 350, 400, 500, 600, 800]
  for (const [i, ms] of waits.entries()) {
    await go(page, `visit-${i}`)
    await page.waitForTimeout(ms)
    await go(page, `next-${i}`)
    await loaded(page)
    await page.waitForTimeout(100)
    const t = await now(page)
    if (Math.floor(t * FPS) !== 100 || (await saved(page)) !== 100) wrong.push(`left after ${ms} ms: at ${t.toFixed(3)}, saved ${await saved(page)}`)
  }
  expect(wrong).toEqual([])
})

test('playing from a line, then another tool: it opens where it was left', async ({ page, browserName }) => {
  await open(page, null)
  const wrong: string[] = []
  for (let i = 0; i < 6; i++) {
    await go(page, `transcript-${i}`)
    await loaded(page)
    const left = await page.evaluate(
      (ms) =>
        new Promise<number>((resolve) => {
          const w = window as unknown as W
          const p = w.__player()!
          p.video()!.muted = true
          // A line clicked, then double-clicked: held on it, then played.
          p.seek(3)
          p.seek(3, true)
          setTimeout(() => {
            const t = p.video()!.currentTime
            w.__tool('next')
            resolve(t)
          }, ms)
        }),
      400 + i * 250,
    )
    await loaded(page)
    await page.waitForTimeout(100)
    const t = await now(page)
    if (Math.abs(t - left) > 0.15) wrong.push(`left at ${left.toFixed(3)}, opened at ${t.toFixed(3)}, saved frame ${await saved(page)}`)
  }
  console.log(`TEARDOWN [${browserName}] ${await page.evaluate(() => (window as unknown as W).__teardown.join(' | '))}`)
  expect(wrong).toEqual([])
})

test('a place chosen as it loads wins over the remembered one, the head included', async ({ page }) => {
  await open(page, 100)
  await go(page, 'a')
  await loaded(page)
  await page.evaluate(() => (window as unknown as W).__player()!.seek(0))
  await loaded(page)
  await go(page, 'b')
  await loaded(page)
  await page.waitForTimeout(100)
  expect(Math.floor((await now(page)) * FPS)).toBe(0)
  expect(await saved(page)).toBe(0)
})

test('while it loads, the timecode is the place it opens on, never the head', async ({ page }) => {
  await open(page, 100)
  // Every timecode shown from the first render until it's there.
  const seen = await page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const seen: string[] = []
        const t0 = performance.now()
        ;(window as unknown as W).__tool('a')
        const tick = () => {
          const tc = document.querySelector('[data-testid="tools"] [data-stage] span')?.textContent ?? ''
          if (tc && seen[seen.length - 1] !== tc) seen.push(tc)
          if (performance.now() - t0 > 2500) resolve(seen)
          else requestAnimationFrame(tick)
        }
        tick()
      }),
  )
  expect(seen).toEqual([(100.5 / FPS).toFixed(3)])
})
