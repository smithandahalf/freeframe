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

test('opened deep in the film, the line at the playhead is in view and stays there', async ({ page }, info) => {
  test.setTimeout(120_000)
  await open(page, 200, 'new')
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
  console.log('DEEP', info.project.name, line, seen.join(' | '))
  const m = /^(-?\d+)\.\.(-?\d+) of (\d+)$/.exec(seen.at(-1)!)!
  expect(Number(m[1])).toBeGreaterThanOrEqual(-2)
  expect(Number(m[2])).toBeLessThanOrEqual(Number(m[3]) + 2)
})

for (const panel of ['old', 'new'] as const) {
  test('visiting Transcript (' + panel + ' panel), then Cut list: the place is kept', async ({ page }, info) => {
    test.setTimeout(240_000)
    const got: string[] = []
    let bad = 0
    for (const ms of [0, 200, 600, 1500, 4000]) {
      await page.evaluate(() => sessionStorage.clear()).catch(() => {})
      await open(page, 150, panel)
      await page.locator('[data-tab="sync"]').waitFor({ timeout: 60_000 })
      await page.waitForTimeout(ms)
      await page.locator('[data-tab="sync"]').click()
      await page.waitForURL('**/sync*')
      await expect.poll(() => film(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(0)
      await page.waitForTimeout(300)
      const f = Math.floor((await film(page)) * FPS)
      if (f !== 150) bad++
      got.push(ms + 'ms:' + f + '/' + (await place(page)))
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    }
    console.log('VISIT', info.project.name, panel, got.join(' '))
    expect(bad).toBe(0)
  })

  test('playing from a line (' + panel + ' panel), then Cut list: it opens where it was left', async ({ page }, info) => {
    test.setTimeout(240_000)
    const got: string[] = []
    let bad = 0
    for (const ms of [0, 100, 400, 1000, 2000]) {
      await page.evaluate(() => sessionStorage.clear()).catch(() => {})
      await open(page, 60, panel)
      const row = page.locator('[data-seg="510"]').or(page.locator('[data-seg="505"]')).first()
      await row.waitFor({ timeout: 60_000 })
      await expect.poll(() => film(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(0)
      await page.evaluate(() => { for (const v of document.querySelectorAll('video')) v.muted = true })
      await row.dblclick()
      await page.waitForTimeout(ms)
      const left = await page.evaluate(() => {
        const v = document.querySelector<HTMLVideoElement>('[data-stage] video')!
        const w = window as unknown as { __at: number }
        w.__at = v.currentTime
        const id = setInterval(() => { if (v.isConnected) w.__at = v.currentTime; else clearInterval(id) }, 5)
        return { t: v.currentTime, paused: v.paused }
      })
      await page.locator('[data-tab="sync"]').click()
      await page.waitForURL('**/sync*')
      await expect.poll(() => film(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(0)
      await page.waitForTimeout(300)
      const at = await page.evaluate(() => (window as unknown as { __at: number }).__at)
      const t = await film(page)
      if (t < 2.3 || Math.abs(t - at) > 0.5) bad++
      got.push(ms + 'ms: left ' + left.t.toFixed(2) + (left.paused ? ' paused' : '') + ', last ' + at.toFixed(2) + ', opened ' + t.toFixed(2))
      await page.unrouteAll({ behavior: 'ignoreErrors' })
    }
    console.log('LINE', info.project.name, panel, got.join(' | '))
    expect(bad).toBe(0)
  })
}
