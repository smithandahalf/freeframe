/**
 * How a shot ends in the workspace (fork): in VFX's inline player and by a
 * double-click in Opticals, on the stream carried over from Review. It plays
 * into its last frame and stops there; it never stops on the frame before.
 */
import { expect, test, type Page } from '@playwright/test'
import { APP, makeWorld, review, serveApi } from './workspace-world'

const FPS = 24000 / 1001
const VIDEO = '[data-workspace-slot] [data-stage] video'
const SHOTS: [string, number, number][] = [['NL104_010_010', 18, 60], ['NL104_010_020', 72, 110], ['NL104_020_010', 96, 132], ['NL104_020_020', 140, 200], ['NL104_020_030', 160, 176]]
const OPTICALS: [number, number, number][] = [[0, 30, 54], [1, 96, 120], [3, 160, 196]]

interface Ended { stopped: number; held: number; far: number; rest: number; paused: boolean }
/** From now until it has played and stopped, by the element's own clock. */
const watchEnd = (page: Page, last: number) => page.evaluate(([sel, last, fps]) => {
  const v = document.querySelector<HTMLVideoElement>(sel as string)!
  const own = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!.get!
  const at = () => (own.call(v) as number) * (fps as number) - (last as number)
  const w = window as unknown as { __end: Promise<unknown> }
  w.__end = new Promise((done) => {
    let playing = false, far = -999, stopped = 0, pausedAt = 0, seekedAt = 0
    const t0 = performance.now()
    const poll = setInterval(() => {
      if (playing && !v.paused) far = Math.max(far, at())
      if ((pausedAt && performance.now() - pausedAt > 800) || performance.now() - t0 > 12_000) {
        clearInterval(poll)
        v.removeEventListener('play', play); v.removeEventListener('pause', pause); v.removeEventListener('seeked', seeked)
        done({ stopped, held: stopped < 0 && seekedAt ? seekedAt - pausedAt : 0, far, rest: Math.floor(v.currentTime * (fps as number) + 1e-3), paused: v.paused })
      }
    }, 4)
    const play = () => { playing = true; pausedAt = 0; seekedAt = 0; far = -999 }
    const pause = () => { if (playing) { pausedAt = performance.now(); stopped = at(); far = Math.max(far, stopped) } }
    const seeked = () => { if (pausedAt) seekedAt = performance.now() }
    v.addEventListener('play', play); v.addEventListener('pause', pause); v.addEventListener('seeked', seeked)
  })
}, [VIDEO, last, FPS] as const)
const ended = (page: Page) => page.evaluate(() => (window as unknown as { __end: Promise<unknown> }).__end) as Promise<Ended>

/** The frame number in the picture on screen. */
async function picture(page: Page) {
  const png = (await page.locator('[data-workspace-slot] [data-stage]').screenshot()).toString('base64')
  return page.evaluate(async (b64) => {
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = 384
    c.height = 216
    const g = c.getContext('2d')!
    g.drawImage(img, 0, 0, 384, 216)
    // The picture is 6 to 1, across the middle of a stage that can be any shape.
    const px = g.getImageData(0, 108, 384, 1).data
    let from = 0, to = 383
    const ratio = img.width / img.height
    if (ratio > 6) { const w = (384 * 6) / ratio; from = (384 - w) / 2; to = from + w }
    let n = 0
    for (let b = 0; b < 12; b++) if (px[Math.floor(from + ((b + 0.5) * (to - from)) / 12) * 4] > 128) n |= 1 << b
    return n
  }, png)
}

const PREFIX = process.env.WORKSPACE_PREFIX ?? ''
// How it was opened: from Review (hls.js), or straight in one of the tools that
// start on Safari's own player.
const CASES = [
  ...['review', 'cue-sheet', 'adr', 'continuity'].flatMap((from) => ['VFX', 'Opticals'].map((tool) => ({ from, tool, how: 'fixed' }))),
  ...(process.env.COMPARE_SHOT_END === '1' ? ['VFX', 'Opticals'].flatMap((tool) => [{ from: 'review', tool, how: 'as it was' }, { from: 'cue-sheet', tool, how: 'as it was' }]) : []),
]
for (const { from, tool, how } of CASES)
  test(`${tool}, opened from ${from}: a shot plays into its last frame and stops there${how === 'fixed' ? '' : ' (as it was, for comparison)'}`, async ({ page, browserName }) => {
    test.setTimeout(200_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript((old) => {
      if (old) { localStorage.setItem('ff-fence', 'off'); localStorage.setItem('ff-shot-player', 'keep') }
      localStorage.setItem('ff:vfx-preview-loop', '0')
      localStorage.setItem('ff:vfx-preview-muted', '1')
    }, how !== 'fixed')
    // The default workspace fixture has B-frames. Exercise the shot fence
    // against the server-style stream unless explicitly checking fallback.
    const clip = process.env.FILM === 'b-frames' ? undefined : `${APP}${PREFIX}/harness/ladder/r23976/0/playlist.m3u8`
    await serveApi(page, makeWorld({ clip }))
    if (from === 'review') {
      await page.goto(PREFIX + review('?version=v3'))
      await page.locator('button[data-tab="sync"]').click()
    } else await page.goto(`${PREFIX}${review('')}/${from}`)
    const video = page.locator(VIDEO)
    await page.waitForFunction((s) => (document.querySelector<HTMLVideoElement>(s)?.readyState ?? 0) >= 2, VIDEO, { timeout: 40_000 })
    const engine = () => video.evaluate((v: HTMLVideoElement) => `${v.dataset.engine}${v.dataset.original ? '' : ' (another element)'}`)
    await video.evaluate(async (v: HTMLVideoElement) => { v.dataset.original = 'true'; v.muted = true; v.currentTime = 0.25; await v.play() })
    const opened = await engine()
    if (tool === 'VFX') await page.locator('a[data-tab="vfx"]').click()
    else {
      if (from !== 'review') await page.locator('a[data-tab="sync"]').click()
      await page.locator('[data-cut-view="opticals"]').click()
    }
    await page.waitForTimeout(1500)
    const arrived = await engine()
    // Never without a picture as a player is changed: neither one nor a still.
    await page.evaluate((sel) => {
      const w = window as unknown as { __blank: number }
      w.__blank = 0
      const look = () => {
        const v = document.querySelector<HTMLVideoElement>(sel)
        const c = document.querySelector<HTMLCanvasElement>('[data-changeover]')
        if (v && v.readyState < 2 && c?.style.visibility !== 'visible') w.__blank++
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    }, VIDEO)
    const got: string[] = [], wrong: string[] = []
    const rows: [string | number, number, number][] = tool === 'VFX' ? SHOTS : OPTICALS
    for (let round = 0; round < 2; round++)
      for (const [id, a, b] of rows) {
        await watchEnd(page, b - 1)
        const t0 = Date.now()
        if (tool === 'VFX') await page.locator(`[data-collab-row="${id}"]`).getByText(String(id), { exact: true }).click()
        else await page.locator(`[data-optical-row="${id}"]`).dblclick()
        const e = await ended(page)
        const n = await picture(page)
        const later = n === b - 1 ? n : (await page.waitForTimeout(500), await picture(page))
        if (n !== b - 1 || e.rest !== b - 1 || !e.paused || e.stopped < 0 || e.far >= 1.03) {
          const state = await video.evaluate((element) => {
            const v = element as HTMLVideoElement
            return {
              engine: v.dataset.engine, time: v.currentTime, ready: v.readyState, seeking: v.seeking,
              buffered: Array.from({ length: v.buffered.length }, (_, i) => [v.buffered.start(i), v.buffered.end(i)]),
              checks: (window as Window & { __ffFrameChecks?: unknown[] }).__ffFrameChecks ?? [],
            }
          })
          console.log('WSEND mismatch', JSON.stringify({ from, tool, id, round, expected: b - 1, n, later, ...state }))
        }
        got.push(`${a}-${b - 1}: ${e.stopped.toFixed(2)}${e.stopped < 0 ? ` for ${Math.round(e.held)} ms` : ''} pic ${n}${later !== n ? ` then ${later}` : ''} ${Date.now() - t0 - Math.round(((b - a) / FPS) * 1000)}`)
        if (e.stopped < 0) wrong.push(`${id}: stopped ${(-e.stopped).toFixed(2)} frames before its last, for ${Math.round(e.held)} ms`)
        if (e.far >= 1.03) wrong.push(`${id}: played ${(e.far - 1).toFixed(2)} frames on`)
        if (e.rest !== b - 1 || !e.paused) wrong.push(`${id}: left on ${e.rest}, want ${b - 1}`)
        if (n !== b - 1) wrong.push(`${id}: on screen ${n}${later === n ? '' : `, then ${later}`}, want ${b - 1}`)
      }
    const blank = await page.evaluate(() => (window as unknown as { __blank: number }).__blank)
    console.log(`WSEND ${process.env.FILM ?? ''} ${browserName} ${tool} from ${from}, ${how} [${opened} > ${arrived} > ${await engine()}] blank ${blank}: ${got.join(' | ')}`)
    // (A film with B-frames stops as it used to.)
    if (how === 'fixed') expect(blank).toBe(0)
    if (how === 'fixed' && process.env.FILM !== 'b-frames') expect(wrong).toEqual([])
  })
