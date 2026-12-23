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

for (const panel of ['old', 'new'] as const) test('opened deep in the film (' + panel + ' panel), the line at the playhead is in view and stays there', async ({ page }, info) => {
  test.setTimeout(120_000)
  await open(page, 200, panel)
  const line = Math.floor(((200.5 / FPS)) / STEP)
  await expect(page.locator('[data-seg="' + line + '"]')).toBeAttached({ timeout: 60_000 })
  const seen: string[] = []
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(400)
    seen.push(await page.locator('[data-seg="' + line + '"]').evaluate((el) => {
      let p = el.parentElement!
      while (!/auto|scroll/.test(getComputedStyle(p).overflowY)) p = p.parentElement!
      const r = el.getBoundingClientRect(), l = p.getBoundingClientRect()
      return Math.round(r.top - l.top) + '..' + Math.round(r.bottom - l.top) + ' of ' + Math.round(l.height)
    }))
  }
  console.log('DEEP', info.project.name, panel, line, seen.join(' | '))
  const m = /^(-?\d+)\.\.(-?\d+) of (\d+)$/.exec(seen.at(-1)!)!
  expect(Number(m[1])).toBeGreaterThanOrEqual(-2)
  expect(Number(m[2])).toBeLessThanOrEqual(Number(m[3]) + 2)
})

