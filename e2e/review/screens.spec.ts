/**
 * Screenshots of the review interface (fork), for design review: the real
 * app with realistic fixtures, in each browser, saved under
 * review-shots/<browser>/ and gathered on a contact sheet. Not assertions
 * about pixels: the round trips assert behaviour; these are for eyes.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { makeWorld, review, serveApi, type WorldOptions } from './world'
import { seekVideo } from './frames'

test.describe.configure({ mode: 'serial' })

const dir = (browser: string) => path.join(__dirname, '..', 'review-shots', browser)

async function shot(page: Page, browser: string, name: string, caption: string) {
  fs.mkdirSync(dir(browser), { recursive: true })
  await page.waitForTimeout(400) // menus' open animation
  await page.screenshot({ path: path.join(dir(browser), `${name}.png`) })
  fs.appendFileSync(path.join(dir(browser), 'captions.tsv'), `${name}\t${caption}\n`)
}

async function open(page: Page, q: string, size: { width: number; height: number }, opts: WorldOptions = {}) {
  await page.setViewportSize(size)
  await serveApi(page, makeWorld(opts))
  await page.goto(review(q))
  const video = page.locator('[data-review-media] video')
  await expect(video).toBeAttached()
  await video.evaluate((v: HTMLVideoElement) => new Promise((r) => (v.readyState >= 2 ? r(null) : v.addEventListener('loadeddata', () => r(null), { once: true }))))
  await page.mouse.move(0, 0)
  return video
}

const sizes = [
  { name: '01-viewer-1920x1080', width: 1920, height: 1080, caption: 'Full viewer, 1920×1080' },
  { name: '02-viewer-1440x900', width: 1440, height: 900, caption: 'MacBook-sized viewer, 1440×900' },
  { name: '03-viewer-1280x800', width: 1280, height: 800, caption: 'Smaller viewer, 1280×800' },
  { name: '04-viewer-900x700', width: 900, height: 700, caption: 'Narrow viewer, 900×700' },
]

test.beforeAll(async ({ browserName }) => {
  fs.rmSync(dir(browserName), { recursive: true, force: true })
})

for (const s of sizes) {
  test(`viewer at ${s.width}×${s.height}`, async ({ page, browserName }) => {
    const video = await open(page, '?version=v3', s)
    await seekVideo(video, 101)
    await shot(page, browserName, s.name, s.caption)
  })
}

test('menus open', async ({ page, browserName }) => {
  await open(page, '?version=v3', { width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Review' }).click()
  await shot(page, browserName, '05-review-menu', 'Review ▾ open')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Tools' }).click()
  await shot(page, browserName, '06-tools-menu', 'Tools ▾ open (current cut, v3)')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^v3/ }).click()
  await shot(page, browserName, '07-version-menu', 'Version menu open, New version… at the foot')
})

for (const [n, tab, frame, label] of [
  ['08', 'Transcript', 96, 'Transcript'],
  ['09', 'Cues', 100, 'Cues'],
  ['10', 'VFX', 100, 'VFX'],
] as const) {
  test(`${label} with a selected row, another hovered`, async ({ page, browserName }) => {
    const video = await open(page, '?version=v3', { width: 1440, height: 900 })
    await page.getByRole('button', { name: tab, exact: true }).click()
    await seekVideo(video, frame)
    // Down to the next row (the keys' selection), then the pointer on another.
    await video.focus()
    await page.keyboard.press('ArrowDown')
    const rows = page.locator('.ff-row')
    // Populated, not an empty or error state.
    await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(10)
    await expect(page.locator('.ff-row[data-selected]')).toHaveCount(1)
    const count = await rows.count()
    await rows.nth(Math.min(count - 1, 5)).hover()
    await shot(page, browserName, `${n}-${label.toLowerCase()}-selected`, `${label}: one row selected (full-row fill), another hovered`)
  })
}

// Chat and Sound effects in the corner (fork): the buttons in the sidebar's
// strip, their pop-ups, a window, and the sidebar closed.
test('corner buttons: composer open, panels, pop-ups, window, sidebar closed', async ({ page, browserName }) => {
  for (const size of [{ width: 1440, height: 900 }, { width: 900, height: 700 }]) {
    const video = await open(page, '?version=v3', size)
    await seekVideo(video, 101)
    const box = page.locator('textarea').first()
    await box.click()
    await box.fill('Trim two frames off the head of this shot')
    await shot(page, browserName, `14-corner-composer-${size.width}`, `Comments, composer open, ${size.width}×${size.height}: Chat and Sounds in the strip under Public/Send`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Fields', exact: true }).click()
  await shot(page, browserName, '15-corner-fields', 'Fields: the same strip, buttons in the same place')
  await page.getByRole('button', { name: 'Transcript', exact: true }).click()
  await page.locator('.ff-row').last().evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await shot(page, browserName, '16-corner-transcript-end', 'Transcript scrolled to the end: the last line wholly above the strip')
  await page.getByRole('button', { name: 'Cues', exact: true }).click()
  await page.locator('.ff-row').last().evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await shot(page, browserName, '17-corner-cues-end', 'Cues scrolled to the end')

  await page.getByRole('button', { name: 'Comments', exact: true }).click()
  await page.getByRole('button', { name: 'Chat', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Chat' })).toBeVisible()
  await shot(page, browserName, '18-chat-corner-popup', 'Chat open as the corner pop-up (from its button)')
  await page.getByRole('dialog', { name: 'Chat' }).getByRole('button', { name: 'Hide' }).click()
  await page.getByRole('button', { name: 'Sounds', exact: true }).click()
  const sfx = page.getByRole('dialog', { name: 'Sound effects' })
  await expect(sfx).toBeVisible()
  await shot(page, browserName, '19-sounds-corner-popup', 'Sound effects open as the corner pop-up')
  await sfx.getByRole('button', { name: 'Window you can move and resize' }).click()
  await shot(page, browserName, '20-sounds-window', 'Sound effects as a window you can move and resize; Chat\'s button back in the corner')
  await sfx.getByRole('button', { name: 'Hide' }).click()
  await shot(page, browserName, '21-closed', 'Both closed: the two round buttons in the strip')

  await page.getByRole('button', { name: /sidebar/i }).last().click()
  await page.locator('[data-review-media]').hover()
  await shot(page, browserName, '22-sidebar-closed', 'Sidebar closed: buttons float in the corner; the transport row ends short of them')
  await page.setViewportSize({ width: 900, height: 700 })
  await page.locator('[data-review-media]').hover()
  await shot(page, browserName, '23-sidebar-closed-900', 'Sidebar closed, 900×700')
})

test('a workspace opened from Review, with Back to Review', async ({ page, browserName }) => {
  const video = await open(page, '?version=v3', { width: 1440, height: 900 })
  await seekVideo(video, 120)
  await page.getByRole('button', { name: 'Tools' }).click()
  await page.getByRole('menuitem', { name: /^VFX/ }).click()
  await expect(page.getByTestId('back-to-review')).toBeVisible()
  await expect(page.getByText('NL104_010_010').first()).toBeVisible()
  await page.waitForTimeout(1500)
  await shot(page, browserName, '11-workspace-back-to-review', 'VFX workspace opened from Review: Back to Review in the tab strip')
})

test('a historical version: unavailable tools disabled', async ({ page, browserName }) => {
  await open(page, '?version=v2', { width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Tools' }).click()
  await shot(page, browserName, '12-historical-tools', 'v2 (older cut): Tools with unavailable workspaces greyed out, saying why')
})

test('newest upload without an AAF', async ({ page, browserName }) => {
  await open(page, '?version=v4', { width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Tools' }).click()
  await shot(page, browserName, '13-newest-no-aaf-tools', 'v4 (no AAF yet): AAF workspaces greyed out; Transcript available')
})

test('contact sheet', async ({ page, browserName }) => {
  const d = dir(browserName)
  const captions = fs
    .readFileSync(path.join(d, 'captions.tsv'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => l.split('\t') as [string, string])
  const cells = captions
    .map(([name, caption]) => {
      const b64 = fs.readFileSync(path.join(d, `${name}.png`)).toString('base64')
      return `<figure><img src="data:image/png;base64,${b64}"><figcaption><b>${name}</b> ${caption}</figcaption></figure>`
    })
    .join('')
  const html = `<!doctype html><meta charset="utf-8"><title>Review interface: ${browserName}</title>
<style>body{margin:0;padding:24px;background:#0e0e11;color:#eaeaed;font:13px -apple-system,system-ui,sans-serif}
h1{font-size:18px;margin:0 0 16px}main{display:grid;grid-template-columns:repeat(3,1fr);gap:20px}
figure{margin:0}img{width:100%;border:1px solid #2a2a34;border-radius:6px}figcaption{margin-top:6px;color:#a0a0ab}b{color:#eaeaed}</style>
<h1>FreeFrame review interface: ${browserName} (#379 + #380 + #381 + #383)</h1><main>${cells}</main>`
  fs.writeFileSync(path.join(d, '00-contact-sheet.html'), html)
  await page.setViewportSize({ width: 2400, height: 1200 })
  await page.setContent(html)
  await page.screenshot({ path: path.join(d, '00-contact-sheet.png'), fullPage: true })
})
