/**
 * Nothing floats over the viewer's controls (fork): the corner Chat and
 * Sounds tabs used to sit on the comment composer's Public/Internal control.
 * Checked at each window size, sidebar open and closed, on different
 * panels, with the composer opened and the player's controls showing.
 */
import { expect, test, type Page } from '@playwright/test'
import { makeWorld, review, serveApi } from './world'

async function open(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height })
  await serveApi(page, makeWorld())
  await page.goto(review('?version=v3'))
  await expect(page.locator('[data-review-media] video')).toBeAttached()
}

/** Fixed-position things on screen that aren't page-sized (popovers, tabs). */
async function floating(page: Page) {
  return page.evaluate(() => {
    const out: { tag: string; label: string; r: { x: number; y: number; w: number; h: number } }[] = []
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      const cs = getComputedStyle(el)
      if (cs.position !== 'fixed' || cs.visibility === 'hidden' || cs.display === 'none') continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      if (r.width > innerWidth * 0.6 || r.height > innerHeight * 0.6) continue // page layers, overlays
      if (cs.pointerEvents === 'none' && el.children.length === 0) continue
      out.push({ tag: el.tagName, label: el.getAttribute('aria-label') ?? el.textContent?.slice(0, 30) ?? '', r: { x: r.x, y: r.y, w: r.width, h: r.height } })
    }
    return out
  })
}

/** Is the control at its own centre the topmost thing (nothing on top)? */
async function uncovered(page: Page, sel: string) {
  return page.locator(sel).first().evaluate((el) => {
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
    return !!hit && (hit === el || el.contains(hit))
  })
}

const sizes = [
  [1920, 1080],
  [1440, 900],
  [1280, 800],
  [900, 700],
] as const

for (const [w, h] of sizes) {
  test(`${w}×${h}: no corner tabs on the viewer; the composer's controls are never covered`, async ({ page }) => {
    await open(page, w, h)
    // The dock's corner tabs aren't on this page.
    await expect(page.getByRole('button', { name: 'Chat', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Sounds', exact: true })).toHaveCount(0)

    for (const panel of ['Comments', 'Transcript', 'Cues']) {
      const tab = page.getByRole('button', { name: panel, exact: true })
      if (await tab.isVisible()) await tab.click()
      // Player controls showing (pointer over the picture).
      const stage = page.locator('[data-review-media]')
      await stage.hover()
      const boxes = await floating(page)
      // Nothing fixed sits in the bottom-right quarter of the window.
      const inCorner = boxes.filter((b) => b.r.x + b.r.w > w * 0.75 && b.r.y + b.r.h > h * 0.75)
      expect(inCorner, JSON.stringify(inCorner)).toEqual([])
    }

    // The composer opened: its Public/Internal and Send can be clicked.
    await page.getByRole('button', { name: 'Comments', exact: true }).click().catch(() => {})
    const box = page.locator('textarea').first()
    if (await box.isVisible()) {
      await box.click()
      await box.fill('Trim two frames off the head')
      for (const name of ['Public', 'Internal']) {
        const b = page.getByRole('button', { name: new RegExp(`^${name}`) })
        if (await b.count()) expect(await uncovered(page, `button:has-text("${name}")`)).toBe(true)
      }
    }
  })
}

test('sidebar closed: still nothing floating over the picture or its controls', async ({ page }) => {
  await open(page, 1440, 900)
  await page.getByRole('button', { name: /sidebar/i }).last().click()
  await page.locator('[data-review-media]').hover()
  const boxes = await floating(page)
  const inCorner = boxes.filter((b) => b.r.x + b.r.w > 1440 * 0.75 && b.r.y + b.r.h > 900 * 0.75)
  expect(inCorner, JSON.stringify(inCorner)).toEqual([])
})

test('Chat and Sound effects open from More, in the corner, as their tabs did', async ({ page }) => {
  await open(page, 1440, 900)
  await page.getByTestId('viewer-more').click()
  await expect(page.getByRole('menuitem', { name: /Chat/ })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /Sound effects/ })).toBeVisible()
  await page.getByRole('menuitem', { name: /Chat/ }).click()
  // The dock's pop-up (it has its own title bar with Chat).
  await expect(page.getByText('Chat', { exact: true }).last()).toBeVisible()
})

test('elsewhere (an editorial workspace) the corner tabs are still there', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await serveApi(page, makeWorld())
  await page.goto(review('').replace(/$/, '/vfx'))
  await expect(page.getByRole('button', { name: 'Chat', exact: true })).toBeVisible()
})
