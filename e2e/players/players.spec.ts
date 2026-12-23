import { expect, test, type Locator, type Page } from '@playwright/test'

/** Players in WebKit (fork): the bugs the Mac app found, caught here first. */

async function coverOpacity(page: Page) {
  return page.locator('[aria-hidden].bg-black').first().evaluate((el) => getComputedStyle(el).opacity)
}

test('the quick look shows the shot, not a black screen, and plays', async ({ page }) => {
  await page.goto('/harness/players')
  await page.getByTestId('open-quick-look').click()
  // The quick look's own picture (not the small hover frame's).
  const video = page.getByRole('dialog').locator('video.w-full')
  await expect(video).toBeVisible()
  // The black cover comes off within a couple of seconds.
  await expect.poll(() => coverOpacity(page), { timeout: 8000 }).toBe('0')
  // It's on the shot (it starts at 4 s).
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 8000 }).toBeGreaterThanOrEqual(3.5)
})

test('a bar click keeps a playing player playing, and a paused one paused', async ({ page }) => {
  await page.goto('/harness/players')
  const box = page.getByTestId('mark')
  const video = box.locator('video.w-full')
  await expect(video).toBeVisible()
  await video.evaluate((v: HTMLVideoElement) => new Promise((r) => (v.readyState >= 2 ? r(null) : v.addEventListener('loadeddata', () => r(null), { once: true }))))
  const bar = box.locator('div.cursor-pointer.touch-none').first()
  const b = await bar.boundingBox()
  if (!b) throw new Error('no bar')

  // Paused: stays paused, moved.
  await page.mouse.click(b.x + b.width * 0.5, b.y + b.height / 2)
  await expect(page.getByTestId('mark-state')).toContainText('paused')
  const at = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
  expect(at).toBeGreaterThan(5)

  // Playing: plays on after the click.
  await video.evaluate((v: HTMLVideoElement) => { v.muted = true; return v.play() })
  await expect(page.getByTestId('mark-state')).toContainText('playing')
  await page.mouse.click(b.x + b.width * 0.2, b.y + b.height / 2)
  await expect(page.getByTestId('mark-state')).toContainText('playing')
})

test('Quick Look keeps the released frame after a rapid scrub and clamps Out', async ({ page }) => {
  await page.goto('/harness/players')
  await page.getByTestId('open-quick-look').click()
  const video = page.getByRole('dialog').locator('video.w-full')
  // Playing: it opens paused on the first frame for a moment, and a pause
  // then would have nothing to pause (pausing the opening is tested below).
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.currentTime >= 3.5 && !v.paused)).toBe(true)
  await video.evaluate((v: HTMLVideoElement) => v.pause())
  const bar = page.getByTestId('preview-scrub')
  await bar.evaluate(async (el) => {
    await Promise.all(el.closest('[role="dialog"]')?.getAnimations().map((a) => a.finished) ?? [])
  })
  const b = await bar.boundingBox()
  if (!b) throw new Error('missing Quick Look bar')
  const move = (p: number) => page.mouse.move(b.x + b.width * p, b.y + b.height / 2)
  const parked = async (target: number) => {
    const atFrame = () => video.evaluate((v: HTMLVideoElement, t) =>
      v.paused && !v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - t) < 0.5 / 24, target)
    await expect.poll(atFrame, { timeout: 8000 }).toBe(true)
    // Keep watching through the startup retry window for a late seek.
    for (let i = 0; i < 8; i++) {
      await page.waitForTimeout(200)
      expect(await atFrame()).toBe(true)
    }
    expect(await coverOpacity(page)).toBe('0')
  }

  await move(0.1)
  await page.mouse.down()
  for (const p of [0.95, 0.2, 0.85, 0.05, 0.75]) await move(p)
  // The fixture starts at the 4 s frame centre and ends at 8 s exclusive.
  await move(12.5 / 96.5)
  await page.mouse.up()
  await parked(4.5)

  await move(0.3)
  await page.mouse.down()
  await move(1.02)
  await page.mouse.up()
  await parked(8 - 0.5 / 24)
})

/** Opens the quick look; its video, once there's a picture. */
async function openLook(page: Page) {
  await page.goto('/harness/players')
  await page.getByTestId('open-quick-look').click()
  return page.getByRole('dialog').locator('video.w-full')
}
/** Paused in the frame at `t`, and still there well after anything late could have moved it. */
async function stays(video: Locator, t: number) {
  const at = () => video.evaluate((v: HTMLVideoElement) => ({ t: v.currentTime, still: v.paused && !v.seeking }))
  await expect.poll(async () => { const s = await at(); return s.still && Math.abs(s.t - t) < 0.5 / 24 }, { timeout: 8000 }).toBe(true)
  for (let i = 0; i < 10; i++) {
    await video.page().waitForTimeout(150)
    const s = await at()
    expect(s.still, JSON.stringify(s)).toBe(true)
    expect(Math.abs(s.t - t), JSON.stringify(s)).toBeLessThan(0.5 / 24)
  }
}

test('Quick Look: Space while it opens keeps it on the first frame', async ({ page }) => {
  await page.goto('/harness/players')
  // Pressed the moment it's parked on the shot, before it plays.
  await page.evaluate(() => {
    const look = () => {
      const v = document.querySelector<HTMLVideoElement>('[role="dialog"] video.w-full')
      if (v && v.readyState >= 1 && v.currentTime > 3.9 && v.paused) {
        v.closest('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
        ;(window as unknown as { __pressed?: boolean }).__pressed = true
      } else requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await page.getByTestId('open-quick-look').click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __pressed?: boolean }).__pressed === true)).toBe(true)
  const video = page.getByRole('dialog').locator('video.w-full')
  await stays(video, 4)
  expect(await coverOpacity(page)).toBe('0')
  // And again: it plays.
  await page.getByRole('dialog').press(' ')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 4.1)).toBe(true)
})

// The seek to the last frame waits for its pause to take. Whatever is done in
// between wins: here, in the pause's own event, the last moment there is.
for (const [what, wanted] of [['the bar', 5], ['a step to the first frame', 4], ['the next shot', null]] as const) {
  test(`Quick Look: ${what} as it stops isn't undone by its own seek`, async ({ page }) => {
    const video = await openLook(page)
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.paused && v.currentTime > 4)).toBe(true)
    await video.evaluate((v: HTMLVideoElement, what) => {
      const dialog = v.closest('[role="dialog"]')!
      const key = (k: string) => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
      v.addEventListener('pause', () => {
        ;(window as unknown as { __at?: number }).__at = v.currentTime
        if (what === 'a step to the first frame') key('i')
        else if (what === 'the next shot') key('ArrowDown')
        else {
          const bar = dialog.querySelector<HTMLElement>('[data-testid="preview-scrub"]')!
          bar.setPointerCapture = () => {} // a made-up pointer has none
          const r = bar.getBoundingClientRect()
          // One second in, of 4 s and the half frame before them.
          const at = { bubbles: true, cancelable: true, pointerId: 1, buttons: 1, clientX: r.left + (r.width * 24.5) / 96.5, clientY: r.top + r.height / 2 }
          bar.dispatchEvent(new PointerEvent('pointerdown', at))
          bar.dispatchEvent(new PointerEvent('pointerup', { ...at, buttons: 0 }))
        }
      }, { once: true })
      // Close to the end, so it stops by itself soon.
      v.currentTime = 7.3
    }, what)
    await expect.poll(() => page.evaluate(() => (window as unknown as { __at?: number }).__at ?? 0), { timeout: 8000 }).toBeGreaterThan(7.5)
    if (wanted !== null) return stays(video, wanted)
    // Shot B (1 s to 3 s) opens and plays to its own last frame, never A's.
    await stays(video, 3 - 0.5 / 24)
  })
}
