import { expect, test, type Page } from '@playwright/test'

/**
 * A quick look on a slow or broken connection (fork): it stays covered, says
 * it's waiting, and never shows or plays anything but its shot. Chrome only:
 * Safari's own player fetches outside what a test can hold back.
 *
 * Shot: frames 100-111 of the numbered clip, in the third segment (96-143).
 */
const A = 100
const Z = 111
const SEGMENT = '**/harness/frames2.m4s'

/** Reads every refresh from the start: whether it's covered, what frame is on screen, whether it's playing. */
async function watch(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('ff:vfx-preview-muted', '1')
    const seen: { n: number; covered: boolean; playing: boolean }[] = []
    ;(window as unknown as { __seen: typeof seen }).__seen = seen
    const c = document.createElement('canvas')
    c.width = 384
    c.height = 64
    const look = () => {
      requestAnimationFrame(look)
      const v = document.querySelector<HTMLVideoElement>('[role="dialog"] video')
      const g = c.getContext('2d', { willReadFrequently: true })
      if (!v || !g) return
      const covered = Number((v.nextElementSibling as HTMLElement | null)?.style.opacity || 0) > 0.5
      let n = -1 // no picture at all
      if (v.readyState >= 2) {
        g.drawImage(v, 0, 0, 384, 64)
        const px = g.getImageData(0, 24, 384, 1).data
        n = 0
        for (let b = 0; b < 12; b++) if (px[Math.floor((b + 0.5) * 32) * 4] > 128) n |= 1 << b
      }
      const now = { n, covered, playing: !v.paused }
      const last = seen[seen.length - 1]
      if (!last || last.n !== n || last.covered !== covered || last.playing !== now.playing) seen.push(now)
    }
    requestAnimationFrame(look)
  })
}
type Seen = { n: number; covered: boolean; playing: boolean }
const seenSoFar = (page: Page) => page.evaluate(() => (window as unknown as { __seen: Seen[] }).__seen)
const shown = (seen: Seen[]) => seen.filter((s) => !s.covered && s.n >= 0).map((s) => s.n)

/** Opened on its first frame, stopped on its last, and never on another. */
async function playsItsShot(page: Page) {
  await expect.poll(async () => { const s = await seenSoFar(page); const l = s[s.length - 1]; return !!l && l.n === Z && !l.covered && !l.playing }, { timeout: 15_000 }).toBe(true)
  const frames = shown(await seenSoFar(page))
  expect(frames[0], frames.join(',')).toBe(A)
  expect(frames.filter((n) => n < A || n > Z), frames.join(',')).toEqual([])
}
/** Nothing uncovered, nothing playing, so far. */
async function stillWaiting(page: Page) {
  const seen = await seenSoFar(page)
  expect(shown(seen)).toEqual([])
  expect(seen.some((s) => s.playing)).toBe(false)
}

test('a slow first segment: covered past the old four seconds, then its shot', async ({ page }) => {
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  await page.route(SEGMENT, async (route) => {
    await held
    await route.continue()
  })
  await watch(page)
  await page.goto(`/harness/look?shot=${A}-${Z}`)
  await page.waitForTimeout(7000)
  await stillWaiting(page)
  await expect(page.getByRole('dialog').locator('.animate-spin')).toBeVisible()
  release()
  await playsItsShot(page)
  await expect(page.getByRole('dialog').locator('.animate-spin')).toHaveCount(0)
})

test('a segment that never comes: says so, and Try again opens it', async ({ page }) => {
  let block = true
  await page.route(SEGMENT, async (route) => {
    if (block) return // never answered
    await route.continue()
  })
  await watch(page)
  await page.goto(`/harness/look?shot=${A}-${Z}`)
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 25_000 })
  await stillWaiting(page)
  block = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await playsItsShot(page)
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
})

test('a segment that fails: never another picture, never playing', async ({ page }) => {
  await page.route(SEGMENT, (route) => route.abort())
  await watch(page)
  await page.goto(`/harness/look?shot=${A}-${Z}`)
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 25_000 })
  await page.waitForTimeout(2000)
  await stillWaiting(page)
})

test('Space while it waits: it opens on its first frame and stays there', async ({ page }) => {
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  await page.route(SEGMENT, async (route) => {
    await held
    await route.continue()
  })
  await watch(page)
  await page.goto(`/harness/look?shot=${A}-${Z}`)
  await page.waitForTimeout(1500)
  await page.getByRole('dialog').press(' ')
  release()
  await expect.poll(async () => shown(await seenSoFar(page))).toEqual([A])
  await page.waitForTimeout(1500)
  expect(shown(await seenSoFar(page))).toEqual([A])
  expect((await seenSoFar(page)).some((s) => s.playing)).toBe(false)
})
