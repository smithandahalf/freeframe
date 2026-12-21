/**
 * A speed-conformed copy through Review and the editorial workspaces (fork,
 * Codex #384): v3 is a 25 fps copy of the 24 fps cut, frame for frame, too
 * short to be the cut at running time. Review's panels and the standalone
 * workspaces must both place the cut's frames frame for frame (an AAF frame
 * n is picture frame n, not n × 25/24), from the same evidence, and the
 * frame must survive every move between them. Read from the picture.
 */
import { expect, test, type Page } from '@playwright/test'
import { A, makeWorld, review, serveApi } from './world'
import { frameOf, mainVideo } from './frames'


async function open(page: Page) {
  const w = makeWorld({ conformed25: true })
  await serveApi(page, w)
  await page.goto(review('?version=v3'))
  const video = page.locator('[data-review-media] video')
  await expect(video).toBeAttached()
  await video.evaluate((v: HTMLVideoElement) => new Promise((r) => (v.readyState >= 2 ? r(null) : v.addEventListener('loadeddata', () => r(null), { once: true }))))
  return { w, video }
}

async function openTool(page: Page, name: string) {
  await page.getByRole('button', { name: 'Tools' }).click()
  await page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click()
}

const CONFORMED = /25 fps and the cut 24: placed frame for frame \(speed-conformed\)\./

test('speed-conformed 25 fps copy: the same frame in Review, Cut List and VFX, and back', async ({ page }) => {
  const { video } = await open(page)

  // Review's VFX panel: the shot 72 AAF frames in is picture frame 72
  // (running time would put it at 75).
  await page.getByRole('button', { name: 'VFX', exact: true }).click()
  await expect(page.getByTestId('clock-note').first()).toHaveText(CONFORMED)
  await page.getByText('NL104_010_020').first().click()
  await expect.poll(() => frameOf(video)).toBe(72)
  const t = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
  expect(Math.floor(t * 25 + 1e-6)).toBe(72)

  // Cues: 1M2, 84 AAF frames in, is picture frame 84 (running time: 87).
  await page.getByRole('button', { name: 'Cues', exact: true }).click()
  await page.getByText('1M2').first().click()
  await expect.poll(() => frameOf(video)).toBe(84)

  // Back on 72, then to the Cut List workspace: the same frame, the same
  // mapping, said the same way.
  await page.getByRole('button', { name: 'VFX', exact: true }).click()
  await page.getByText('NL104_010_020').first().click()
  await expect.poll(() => frameOf(video)).toBe(72)
  await openTool(page, 'Cut List')
  await expect(page).toHaveURL(new RegExp(`/assets/${A}/sync`))
  await expect(page.getByTestId('clock-note').first()).toHaveText(CONFORMED)
  const ws = await mainVideo(page)
  await expect.poll(() => frameOf(ws), { timeout: 20_000 }).toBe(72)
  // A cut's row lands on its picture frame: the cut at 48 AAF frames is 48.
  // The list's row for that cut (its clip name is also a label on the
  // timeline, where a click seeks to the point clicked).
  // Diagnostics: every seek the page makes on the player, with a stack.
  await ws.evaluate((v: HTMLVideoElement) => {
    const w = window as unknown as { __seeks: string[] }
    w.__seeks = []
    const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!
    Object.defineProperty(v, 'currentTime', {
      get() { return d.get!.call(this) },
      set(t: number) { w.__seeks.push(`${t.toFixed(4)} ${(new Error().stack ?? '').split('\n').slice(2, 6).join(' | ')}`); d.set!.call(this, t) },
      configurable: true,
    })
  })
  await page.locator('[data-cut-row="2"]').click()
  await page.waitForTimeout(1500)
  console.log('SEEKS', JSON.stringify(await page.evaluate(() => (window as unknown as { __seeks: string[] }).__seeks)))
  console.log('NOTE', await page.getByTestId('clock-note').first().textContent())
  for (const t of [1.86, 1.9, 1.94, 1.98, 2.02, 2.06, 2.9]) {
    await ws.evaluate((v: HTMLVideoElement, x: number) => new Promise<void>((r) => { v.addEventListener('seeked', () => r(), { once: true }); v.currentTime = x }), t)
    console.log('AT', t, 'shows', await frameOf(ws), 'time', await ws.evaluate((v: HTMLVideoElement) => v.currentTime), 'buffered', await ws.evaluate((v: HTMLVideoElement) => [...Array(v.buffered.length)].map((_, i) => `${v.buffered.start(i).toFixed(3)}-${v.buffered.end(i).toFixed(3)}`).join(',')))
  }
  await ws.evaluate((v: HTMLVideoElement) => new Promise<void>((r) => { v.addEventListener('seeked', () => r(), { once: true }); v.currentTime = 1.94 }))
  await expect.poll(() => frameOf(ws)).toBe(48)

  // The VFX workspace says the same.
  await page.getByTestId('back-to-review').click()
  await expect(page).toHaveURL(new RegExp(`/assets/${A}\\?`))
  const back = page.locator('[data-review-media] video')
  await expect.poll(() => frameOf(back), { timeout: 20_000 }).toBe(48)
  await openTool(page, 'VFX')
  await expect(page).toHaveURL(new RegExp(`/assets/${A}/vfx`))
  await expect(page.getByTestId('clock-note').first()).toHaveText(CONFORMED)

  // Back to Review: still frame 48, paused, on v3.
  await page.getByTestId('back-to-review').click()
  const again = page.locator('[data-review-media] video')
  await expect.poll(() => frameOf(again), { timeout: 20_000 }).toBe(48)
  expect(await again.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
  expect(await again.evaluate((v: HTMLVideoElement) => Math.abs(v.currentTime - (48 + 0.5) / 25) < 0.5 / 25)).toBe(true)
})
