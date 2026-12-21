/**
 * Chat and Sound effects stay in the window's bottom-right corner (fork), as
 * round buttons that open the dock's pop-ups there, and the Review page makes
 * room for them: with the sidebar open it ends in a strip they sit in; with
 * it closed the players' bottom rows stop short of them. Checked at each
 * window size, on every sidebar panel, with the composer opened, the
 * player's controls showing and the sidebar closed: nothing you can click is
 * under the buttons, and every panel's last row scrolls fully into view.
 */
import { expect, test, type Page } from '@playwright/test'
import { makeWorld, review, serveApi } from './world'

async function open(page: Page, width: number, height: number, q = '?version=v3') {
  await page.setViewportSize({ width, height })
  await serveApi(page, makeWorld())
  await page.goto(review(q))
  await expect(page.locator('[data-review-media] video')).toBeAttached()
  await expect(launchers(page)).toBeVisible()
}

const launchers = (page: Page) => page.getByTestId('dock-launchers')

/** Things you can click (or that look clickable) drawn under the corner
 *  buttons: an element counts if it is actually hit there, so something
 *  scrolled out of a list or clipped doesn't. */
async function under(page: Page) {
  return page.evaluate(() => {
    const dock = document.querySelector('[data-testid=dock-launchers]')
    if (!dock) return ['no launchers']
    const L = dock.getBoundingClientRect()
    const out = new Set<string>()
    for (let x = L.left + 2; x < L.right - 1; x += 6) {
      for (let y = L.top + 2; y < L.bottom - 1; y += 6) {
        for (const el of document.elementsFromPoint(x, y) as HTMLElement[]) {
          if (dock.contains(el)) continue
          const cs = getComputedStyle(el)
          const clickable =
            el.matches('button, a[href], input, textarea, select, [role=slider], [role=button], [role=tab], [contenteditable=true], .ff-row') ||
            cs.cursor === 'pointer' || cs.cursor === 'text' || cs.cursor === 'col-resize'
          if (!clickable || cs.pointerEvents === 'none') continue
          out.add(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}"`)
        }
      }
    }
    return [...out]
  })
}

/** The control's middle is the topmost thing there (nothing over it). */
async function uncovered(page: Page, sel: string) {
  return page.locator(sel).first().evaluate((el) => {
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
    return !!hit && (hit === el || el.contains(hit))
  })
}

/** The panel's last row, scrolled to: wholly visible, above the strip. */
async function lastRowClear(page: Page) {
  const rows = page.locator('.ff-row')
  if ((await rows.count()) === 0) return { rows: 0 }
  const last = rows.last()
  await last.evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await page.waitForTimeout(100)
  const r = (await last.boundingBox())!
  const strip = (await page.getByTestId('dock-space').boundingBox())!
  const L = (await launchers(page).boundingBox())!
  return { rows: await rows.count(), bottom: r.y + r.height, stripTop: strip.y, launchTop: L.y }
}

const sizes = [
  [1920, 1080],
  [1440, 900],
  [1280, 800],
  [900, 700],
] as const

for (const [w, h] of sizes) {
  test(`${w}×${h}: the corner buttons sit in the sidebar's strip, over nothing, on every panel`, async ({ page }) => {
    await open(page, w, h)
    const chat = page.getByRole('button', { name: 'Chat', exact: true })
    const sounds = page.getByRole('button', { name: 'Sounds', exact: true })
    await expect(chat).toBeVisible()
    await expect(sounds).toBeVisible()
    // Where they always are: 16px from the right, 12px from the bottom.
    const L = (await launchers(page).boundingBox())!
    expect(Math.round(w - (L.x + L.width))).toBe(16)
    expect(Math.round(h - (L.y + L.height))).toBe(12)
    // Inside the strip at the foot of the sidebar, centred in its height.
    const strip = (await page.getByTestId('dock-space').boundingBox())!
    expect(L.y).toBeGreaterThanOrEqual(strip.y + 10)
    expect(Math.round(strip.y + strip.height)).toBe(h)

    for (const panel of ['Comments', 'Fields', 'Transcript', 'Cues', 'VFX']) {
      const tab = page.getByRole('button', { name: panel, exact: true })
      if (!(await tab.isVisible())) continue
      await tab.click()
      await page.locator('[data-review-media]').hover() // player controls showing
      expect(await under(page), `${panel}: under the buttons`).toEqual([])
      if (panel !== 'Comments' && panel !== 'Fields') {
        const r = await lastRowClear(page)
        expect(r.rows, `${panel} has rows`).toBeGreaterThan(0)
        expect(r.bottom!, `${panel}: last row above the strip`).toBeLessThanOrEqual(r.stripTop! + 0.5)
        expect(r.bottom!).toBeLessThan(r.launchTop!)
        // Same place on every panel.
        const now = (await launchers(page).boundingBox())!
        expect([now.x, now.y]).toEqual([L.x, L.y])
      }
    }

    // The composer opened, text in it: Public/Internal and Send in the clear.
    await page.getByRole('button', { name: 'Comments', exact: true }).click()
    const box = page.locator('textarea').first()
    await box.click()
    await box.fill('Trim two frames off the head')
    expect(await under(page), 'composer: under the buttons').toEqual([])
    expect(await uncovered(page, 'button:has-text("Public")')).toBe(true)
    const send = page.locator('button[title="Send (Enter)"]')
    if (await send.isVisible()) {
      const s = (await send.boundingBox())!
      expect(s.y + s.height, 'Send above the strip').toBeLessThanOrEqual((await page.getByTestId('dock-space').boundingBox())!.y + 0.5)
    }
  })
}

for (const [w, h] of sizes) {
  test(`${w}×${h} sidebar closed: the player's controls stop short of the buttons`, async ({ page }) => {
    await open(page, w, h)
    const media = (await page.locator('[data-review-media]').boundingBox())!
    await page.getByRole('button', { name: /sidebar/i }).last().click()
    await expect(page.getByTestId('dock-space')).toHaveCount(0)
    await page.locator('[data-review-media]').hover()
    expect(await under(page)).toEqual([])
    // Fullscreen (the transport row's last control) ends left of the buttons.
    const L = (await launchers(page).boundingBox())!
    const fs = page.getByRole('button', { name: /fullscreen/i }).first()
    if (await fs.isVisible()) {
      const f = (await fs.boundingBox())!
      expect(f.x + f.width).toBeLessThanOrEqual(L.x - 4)
    }
    // The picture got the sidebar's width back, and no height was taken.
    const wide = (await page.locator('[data-review-media]').boundingBox())!
    expect(wide.width).toBeGreaterThan(media.width)
    expect(Math.round(wide.height)).toBe(Math.round(media.height))
  })
}

test('the buttons open the corner pop-ups, which drag out into windows, as everywhere', async ({ page }) => {
  await open(page, 1440, 900)
  await page.getByRole('button', { name: 'Sounds', exact: true }).click()
  const sfx = page.getByRole('dialog', { name: 'Sound effects' })
  await expect(sfx).toBeVisible()
  // Its strip stays (no jump in the layout under it).
  await expect(page.getByTestId('dock-space')).toBeVisible()
  // Out into a window by its title bar, then hidden back to its button.
  const bar = sfx.locator('.cursor-move')
  const b = (await bar.boundingBox())!
  await page.mouse.move(b.x + 40, b.y + b.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x - 300, b.y - 200, { steps: 6 })
  await page.mouse.up()
  await expect(sfx.getByRole('button', { name: 'Window you can move and resize' })).toHaveAttribute('aria-pressed', 'true')
  await sfx.getByRole('button', { name: 'Hide' }).click()
  await expect(page.getByRole('button', { name: 'Sounds', exact: true })).toBeVisible()
  // Chat opens on this project's conversation, badge and all, in the corner.
  await page.getByRole('button', { name: 'Chat', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Chat' })).toBeVisible()
})

test('More is only there for what the bar has no room for (Compare when narrow)', async ({ page }) => {
  await open(page, 1440, 900)
  await expect(page.getByRole('button', { name: 'More', exact: true })).toBeHidden()
  await page.setViewportSize({ width: 1100, height: 800 })
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Compare versions'])
})

test('elsewhere (an editorial workspace) the corner buttons are unchanged', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await serveApi(page, makeWorld())
  await page.goto(review('').replace(/$/, '/vfx'))
  await expect(page.getByRole('button', { name: 'Chat', exact: true })).toBeVisible()
  await expect(page.getByTestId('dock-space')).toHaveCount(0)
})
