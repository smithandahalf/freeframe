/**
 * How a shot ends in the workspace (fork): in VFX's inline player and by a
 * double-click in Opticals, on the stream carried over from Review. It plays
 * into its last frame and stops there; it never stops on the frame before.
 */
import { expect, test, type Page } from '@playwright/test'
import { makeWorld, review, serveApi } from './workspace-world'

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

for (const fence of ['on', 'off'])
  for (const tool of ['VFX', 'Opticals'])
    test(`${tool}: a shot plays into its last frame, on the stream carried over from Review${fence === 'off' ? ' (as it was, for comparison)' : ''}`, async ({ page, browserName }) => {
      test.setTimeout(150_000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.addInitScript((f) => {
        localStorage.setItem('ff-fence', f)
        localStorage.setItem('ff:vfx-preview-loop', '0')
        localStorage.setItem('ff:vfx-preview-muted', '1')
      }, fence)
      await serveApi(page, makeWorld())
      await page.goto((process.env.WORKSPACE_PREFIX ?? '') + review('?version=v3'))
      await page.locator('button[data-tab="sync"]').click()
      const video = page.locator(VIDEO)
      await page.waitForFunction((s) => (document.querySelector<HTMLVideoElement>(s)?.readyState ?? 0) >= 2, VIDEO)
      await video.evaluate(async (v: HTMLVideoElement) => { v.dataset.original = 'true'; v.muted = true; v.currentTime = 0.25; await v.play() })
      if (tool === 'VFX') await page.locator('a[data-tab="vfx"]').click()
      if (tool === 'Opticals') await page.getByRole('link', { name: 'Opticals' }).or(page.getByRole('button', { name: 'Opticals' })).first().click()
      await page.waitForTimeout(1200)
      const got: string[] = [], wrong: string[] = []
      const rows = tool === 'VFX' ? SHOTS : OPTICALS
      for (let round = 0; round < 2; round++)
        for (const [id, a, b] of rows) {
          await watchEnd(page, b - 1)
          if (tool === 'VFX') await page.locator(`[data-collab-row="${id}"]`).getByText(String(id), { exact: true }).click()
          else await page.locator(`[data-optical-row="${id}"]`).dblclick()
          const e = await ended(page)
          got.push(`${a}-${b - 1}: ${e.stopped.toFixed(2)}${e.stopped < 0 ? ` for ${Math.round(e.held)} ms` : ''}`)
          if (e.stopped < 0) wrong.push(`${id}: stopped ${(-e.stopped).toFixed(2)} frames before its last, for ${Math.round(e.held)} ms`)
          if (e.far >= 1.03) wrong.push(`${id}: played ${(e.far - 1).toFixed(2)} frames on`)
          if (e.rest !== b - 1 || !e.paused) wrong.push(`${id}: left on ${e.rest}, want ${b - 1}`)
        }
      const engine = await video.evaluate((v: HTMLVideoElement) => `${v.dataset.engine} ${v.dataset.original ? 'carried over' : 'its own'}`)
      console.log(`WSEND ${browserName} ${tool} fence ${fence} (${engine}): ${got.join(' | ')}`)
      if (fence === 'on') expect(wrong).toEqual([])
    })
