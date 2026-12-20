import { expect, test, type Page } from '@playwright/test'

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
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.currentTime >= 3.5)).toBe(true)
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
