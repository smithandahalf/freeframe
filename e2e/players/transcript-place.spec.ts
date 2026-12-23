import { test, expect, type Page } from '@playwright/test'
import { A, FPS, makeWorld, review, serveApi } from './transcript-world'

/** Comparison only. 2,000 lines within the test clip's ten seconds, some of
 *  them long, so a place near its end is deep in the list. */
const KEY = 'ff:playhead:' + A + ':v3'
const N = 2000
const STEP = 0.0049
async function open(page: Page, frame: number, panel: 'old' | 'new') {
  const world = makeWorld()
  const segments = Array.from({ length: N }, (_, i) => ({
    start: i * STEP, end: (i + 1) * STEP, speaker: ['Tess', 'Andy', 'Moderator', null][i % 4],
    text: 'Dialogue ' + i + (i % 3 ? '' : ' and on it goes, a long line that wraps over two or three rows of the panel, as people do when they talk at length'),
  }))
  const plain = world.transcript
  world.transcript = ((vid: string) => ({ ...plain(vid), segments })) as typeof world.transcript
  await serveApi(page, world)
  await page.addInitScript(({ k, frame }) => {
    localStorage.setItem('ff-hls-bandwidth', JSON.stringify({ bps: 2e7, at: Date.now() }))
    if (!sessionStorage.getItem('put')) {
      sessionStorage.setItem('put', '1')
      sessionStorage.setItem(k, JSON.stringify({ frame, num: 24000, den: 1001, at: 1 }))
    }
  }, { k: KEY, frame })
  await page.goto(review('/transcript?version=v3&review=1' + (panel === 'old' ? '&baseline=1' : '')), { waitUntil: 'commit' })
}
const place = (page: Page) => page.evaluate((k) => (JSON.parse(sessionStorage.getItem(k) ?? 'null') as { frame: number } | null)?.frame ?? -1, KEY)
const film = (page: Page) => page.evaluate(() => {
  const v = document.querySelector<HTMLVideoElement>('[data-stage] video')
  return v && v.readyState >= 2 && !v.seeking ? v.currentTime : -1
})

type Box = { top: number; bottom: number; height: number }
const box = (page: Page, line: number) => page.locator('[data-seg="' + line + '"]').evaluate((el): Box => {
  let p = el.parentElement!
  while (!/auto|scroll/.test(getComputedStyle(p).overflowY)) p = p.parentElement!
  const r = el.getBoundingClientRect(), l = p.getBoundingClientRect()
  return { top: Math.round(r.top - l.top), bottom: Math.round(r.bottom - l.top), height: Math.round(l.height) }
}).catch(() => ({ top: -99999, bottom: -99999, height: 0 }))
const out = (b: Box) => b.top < -2 || b.bottom > b.height + 2

// Several places in the film, near the head, the middle and the end.
for (const panel of ['old', 'new'] as const) for (const frame of [30, 90, 120, 160, 200, 238]) {
  test('opened at frame ' + frame + ' (' + panel + ' panel): its line is in view and stays there', async ({ page }, info) => {
    test.setTimeout(120_000)
    await open(page, frame, panel)
    const line = Math.floor((frame + 0.5) / FPS / STEP)
    await expect(page.locator('[data-seg="' + line + '"]')).toBeAttached({ timeout: 60_000 })
    const seen: Box[] = []
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(300)
      seen.push(await box(page, line))
    }
    console.log('DEEP', info.project.name, panel, frame, line, seen.map((b) => (out(b) ? 'OUT ' : '') + b.top + '/' + b.height).join(' | '))
    expect(seen.slice(3).filter(out)).toEqual([])
  })
}

test('played on from deep in the list, the line playing stays in view', async ({ page }, info) => {
  test.setTimeout(120_000)
  await open(page, 120, 'new')
  await page.locator('[data-seg="' + Math.floor(120.5 / FPS / STEP) + '"]').waitFor({ timeout: 60_000 })
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>('[data-stage] video')!
    v.muted = true
    v.playbackRate = 0.25
    return v.play()
  })
  const seen: string[] = []
  let bad = 0
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(400)
    const r = await page.evaluate((STEP) => {
      const v = document.querySelector<HTMLVideoElement>('[data-stage] video')!
      // The page tells the list the time every 200 ms: the line then or since.
      const at = Math.floor(v.currentTime / STEP)
      const list = document.querySelector('.ff-dock-room')!.getBoundingClientRect()
      const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-seg]')).filter((el) => {
        const r = el.getBoundingClientRect()
        return r.bottom > list.top && r.top < list.bottom
      }).map((el) => Number(el.dataset.seg))
      return { at, from: Math.min(...rows), to: Math.max(...rows) }
    }, STEP)
    if (!(r.from <= r.at && r.to >= r.at - 30)) bad++
    seen.push(r.at + ' in ' + r.from + '-' + r.to)
  }
  console.log('PLAY', info.project.name, seen.join(' | '))
  expect(bad).toBeLessThanOrEqual(1)
})
