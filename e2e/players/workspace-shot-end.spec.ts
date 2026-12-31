/**
 * How a shot ends in the workspace (fork): in VFX's inline player and by a
 * double-click in Opticals, on the stream carried over from Review. It plays
 * into its last frame and stops there; it never stops on the frame before.
 */
import { expect, test, type Page } from '@playwright/test'
import { APP, START, makeWorld, review, serveApi } from './workspace-world'

// Optional synthetic AAC fixture. Each shot has a louder final 20 ms.
const bursts = process.env.SHOT_BURSTS === '1'
const FPS = 24000 / 1001
const VIDEO = '[data-workspace-slot] [data-stage] video'
const SHOTS: [string, number, number][] = makeWorld().vfx(null, 'v3', 3, 'test.aaf').shots
  .slice(0, 5).map(row => [row.shot_id, row.record_in - START, row.record_out - START])
// End exactly on each streaming segment boundary. Chromium can report
// a complete buffer but show the first picture of the following segment.
// The same final markers at 60 and 110 can bound a 35- and a 7-frame shot.
const shortShots = bursts && process.env.SHOT_SHORTS === '1'
const ranges = shortShots
  ? SHOTS.slice(0, 2).map(([id], i): [string, number, number] => i === 0 ? [id, 25, 60] : [id, 103, 110])
  : bursts && process.env.SHOT_EDGES === '1'
    ? SHOTS.map(([id], i): [string, number, number] => [id, 48 * i + 18, 48 * (i + 1)])
    : SHOTS
const OPTICALS: [number, number, number][] = [[0, 30, 54], [1, 96, 120], [3, 160, 196]]

interface Ended { sawCover: boolean; black: boolean; gap: number; openingGap: number; first: number; second: number; high: number; stopped: number; held: number; far: number; rest: number; paused: boolean }
/** From now until it has played and stopped, by the element's own clock. */
const watchEnd = (page: Page, last: number) => page.evaluate(([sel, last, fps, sample, short]) => {
  const v = document.querySelector<HTMLVideoElement>(sel as string)!
  const own = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!.get!
  const at = () => (own.call(v) as number) * (fps as number) - (last as number)
  const w = window as unknown as { __end: Promise<unknown> }
  w.__end = new Promise((done) => {
    let playing = false, far = -999, stopped = 0, pausedAt = 0, seekedAt = 0
    const t0 = performance.now()
    // Sample the visible layer through the pause, including the temporary
    // still. A final screenshot by itself misses a flash before the seek.
    let first = -1, second = -1, high = -1, finished = false
    const strip = document.createElement('canvas')
    strip.width = 12
    strip.height = 1
    const ctx = strip.getContext('2d', { willReadFrequently: true })!
    const visibleFrame = () => {
      const still = v.parentElement?.querySelector<HTMLCanvasElement>('[data-shot-tail]')
      ctx.drawImage(still ?? v, 0, 0, 12, 1)
      const px = ctx.getImageData(0, 0, 12, 1).data
      let frame = 0
      for (let i = 0; i < 12; i++) if (px[i * 4] > 128) frame |= 1 << i
      return frame
    }
    let sawCover = false, black = false, previous = 0, gap = 0, openingGap = 0, lastSample = 0
    // The shot opens while paused. Only sample after this click's cover
    // has been raised or its seek has completed, never the previous row.
    let clicked = false, opening = false
    const click = () => { clicked = true }
    document.addEventListener('click', click, { capture: true, once: true })
    const record = () => {
      if (short && second < 0 && playing) {
        const now = performance.now()
        if (lastSample) openingGap = Math.max(openingGap, now - lastSample)
        lastSample = now
      }
      const n = visibleFrame()
      if (first < 0) first = n
      else if (second < 0 && n !== first) second = n
      high = Math.max(high, n)
    }
    const look = () => {
      if (finished) return
      if (short && clicked && !playing) {
        const cover = v.closest('[data-stage]')?.querySelector<HTMLElement>('[data-shot-cover]')
        if (cover?.style.opacity === '1') opening = true
        if (opening && cover?.style.opacity === '0' && !v.seeking && v.readyState >= 2) record()
      }
      if (playing) {
        const now = performance.now()
        gap = Math.max(gap, now - previous)
        previous = now
        // The cover is a sibling layer, invisible to a canvas readback.
        const cover = v.closest('[data-stage]')?.querySelector<HTMLElement>('[data-shot-cover]')
        if (cover) sawCover = true
        if (cover?.style.opacity === '1') black = true
      }
      if (playing && v.readyState >= 2 && ((short && second < 0) || at() > -5)) {
        record()
      }
      requestAnimationFrame(look)
    }
    if (sample) requestAnimationFrame(look)
    const poll = setInterval(() => {
      // At 24 fps the first frame starts halfway through its interval.
      // A delayed animation callback can miss the next picture entirely.
      // Use the existing clock poll as an independent view of the same
      // visible layer. Never infer a picture from currentTime or count a
      // covered frame. Stop the extra reads at the first distinct picture.
      if (playing && !v.paused) {
        far = Math.max(far, at())
        if (short && second < 0 && !v.seeking && v.readyState >= 2) {
          const cover = v.closest('[data-stage]')?.querySelector<HTMLElement>('[data-shot-cover]')
          if (cover?.style.opacity === '0') record()
        }
      }
      if ((pausedAt && performance.now() - pausedAt > 800) || performance.now() - t0 > 12_000) {
        clearInterval(poll)
        document.removeEventListener('click', click, true)
        v.removeEventListener('play', play); v.removeEventListener('pause', pause); v.removeEventListener('seeked', seeked)
        finished = true
        done({ sawCover, black, gap, openingGap, first, second, high, stopped, held: stopped < 0 && seekedAt ? seekedAt - pausedAt : 0, far, rest: Math.floor(v.currentTime * (fps as number) + 1e-3), paused: v.paused })
      }
    }, 4)
    const play = () => {
      if (sample && v.readyState >= 2) record()
      previous = lastSample = performance.now()
      playing = true
      pausedAt = seekedAt = 0
      far = -999
    }
    const pause = () => { if (playing) { pausedAt = performance.now(); stopped = at(); far = Math.max(far, stopped) } }
    const seeked = () => {
      if (pausedAt) seekedAt = performance.now()
      if (clicked && !playing) opening = true
    }
    v.addEventListener('play', play); v.addEventListener('pause', pause); v.addEventListener('seeked', seeked)
  })
}, [VIDEO, last, FPS, bursts, shortShots] as const)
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

test('Cut List keeps the clip name through Out until stepping into the next shot', async ({ page }) => {
  test.skip(!bursts, 'Requires the synthetic AAC ladder')
  const world = makeWorld({ clip: `${APP}${PREFIX}/harness/bursts/r23976/0/playlist.m3u8` })
  const vfx = world.vfx
  world.vfx = (...args) => {
    const result = vfx(...args)
    result.import.cut_points = [0, 45, 52, 123, 174].map(frame => START + frame)
    result.import.cut_clips = ['Before', 'Short', 'Long', 'After', 'End']
    return result
  }
  await serveApi(page, world)
  await page.goto(PREFIX + review('?version=v3'))
  await page.locator('button[data-tab="sync"]').click()
  const stage = page.locator('[data-workspace-picture] [data-stage]')
  const video = stage.locator('video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await video.evaluate((v: HTMLVideoElement) => { v.muted = false; v.volume = 0.2 })
  for (const [index, name, next] of [[1, 'Short', 'Long'], [2, 'Long', 'After'], [1, 'Short', 'Long']] as const) {
    const row = page.locator(`[data-cut-row="${index}"]`)
    await row.click()
    await expect(stage).toContainText(name)
    // Polling only the final still would miss a one-refresh flash.
    const watch = await stage.evaluateHandle((el, nextName) => {
      const result = { started: false, flashed: false }
      const observer = new MutationObserver(() => {
        if (el.textContent?.includes(nextName)) result.flashed = true
      })
      observer.observe(el, { subtree: true, childList: true, characterData: true })
      el.querySelector('video')!.addEventListener('playing', () => { result.started = true }, { once: true })
      return { result, observer }
    }, next)
    await row.dblclick()
    await expect.poll(() => watch.evaluate(w => w.result.started)).toBe(true)
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused && !v.seeking)).toBe(true)
    await expect(stage).toContainText(name)
    expect(await watch.evaluate(w => { w.observer.disconnect(); return w.result.flashed })).toBe(false)
    await watch.dispose()
    await page.keyboard.press('ArrowRight')
    await expect(stage).toContainText(next)
  }
})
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
    if (bursts && tool !== 'VFX') return test.skip()
    await page.addInitScript(({old, sound, fallback}) => {
      if (fallback) localStorage.setItem('ff-fence', 'off')
      if (old) { localStorage.setItem('ff-fence', 'off'); localStorage.setItem('ff-shot-player', 'keep') }
      localStorage.setItem('ff:vfx-preview-loop', '0')
      localStorage.setItem('ff:vfx-preview-muted', sound ? '0' : '1')
    }, {old: how !== 'fixed', sound: bursts, fallback: bursts && process.env.SHOT_FALLBACK === '1'})
    // The default workspace fixture has B-frames. Exercise the shot fence
    // against the server-style stream unless explicitly checking fallback.
    const clip = process.env.FILM === 'b-frames' ? undefined : `${APP}${PREFIX}/harness/${bursts ? 'bursts' : 'ladder'}/r23976/0/playlist.m3u8`
    const world = makeWorld({ clip })
    if (ranges !== SHOTS) {
      const original = world.vfx
      world.vfx = (...args) => {
        const result = original(...args)
        for (const [id, start, end] of ranges) {
          const row = result.shots.find(r => r.shot_id === id)!
          row.record_in = START + start
          row.record_out = START + end
        }
        return result
      }
    }
    await serveApi(page, world)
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
    // Chrome already uses hls.js. Reopening the stream at the first shot
    // can leave a blank stage even when the new decoder loads quickly.
    const keepDecoder = browserName === 'chromium' && tool === 'VFX' && how === 'fixed'
    if (keepDecoder) await video.evaluate((v: HTMLVideoElement) => {
      const emptied = () => { v.dataset.emptiedBeforeShot = 'yes' }
      v.addEventListener('emptied', emptied)
      v.addEventListener('play', () => v.removeEventListener('emptied', emptied), { once: true })
    })
    // WebKit's MediaElementAudioSource can be silent even during ordinary
    // HLS playback. Never count a silent recording there as a pass.
    const measure = bursts && browserName === 'chromium'
    if (measure) await video.evaluate(async (v: HTMLVideoElement) => {
      const ctx = new AudioContext({ sampleRate: 48000 })
      // ScriptProcessor drops whole blocks when the page stalls. Measure
      // on the audio rendering thread, still using 256 samples per peak.
      const moduleURL = URL.createObjectURL(new Blob([`
        class ShotMeter extends AudioWorkletProcessor {
          constructor() { super(); this.n = 0; this.peak = 0 }
          process(inputs, outputs) {
            const samples = inputs[0][0]
            if (!samples) return true
            outputs[0][0].set(samples)
            for (const value of samples) {
              this.peak = Math.max(this.peak, value)
              if (++this.n === 256) {
                if (this.peak > 0.01) this.port.postMessage(this.peak)
                this.n = this.peak = 0
              }
            }
            return true
          }
        }
        registerProcessor('shot-meter', ShotMeter)
      `], { type: 'text/javascript' }))
      try { await ctx.audioWorklet.addModule(moduleURL) }
      finally { URL.revokeObjectURL(moduleURL) }
      const tap = new AudioWorkletNode(ctx, 'shot-meter', { channelCount: 1, channelCountMode: 'explicit' })
      const peaks: number[] = []
      Object.assign(window, { shotPeaks: peaks })
      tap.port.onmessage = e => peaks.push(e.data)
      ctx.createMediaElementSource(v).connect(tap).connect(ctx.destination)
      await ctx.resume()
    })
    // Never without a picture as a player is changed: neither one nor a still.
    await page.evaluate(([sel, audio]) => {
      const w = window as unknown as { __blank: number }
      w.__blank = 0
      // Chrome reports HAVE_METADATA during paused double-click seeks
      // even when it still paints a numbered picture. Every VFX and Opticals
      // fixture frame here is nonzero. Check the white bands, never alpha.
      const strip = document.createElement('canvas')
      strip.width = 12
      strip.height = 1
      const pixels = strip.getContext('2d', {willReadFrequently:true})!
      const hasPicture = (v: HTMLVideoElement) => {
        pixels.clearRect(0,0,12,1)
        try {
          pixels.drawImage(v,0,0,12,1)
          const data = pixels.getImageData(0,0,12,1).data
          return data.some((value,i) => i % 4 === 0 && value > 128)
        } catch { return false }
      }
      const look = () => {
        const v = document.querySelector<HTMLVideoElement>(sel)
        const c = document.querySelector<HTMLCanvasElement>('[data-changeover]')
        // The AAC pass explicitly seeks between shots. A paused seek is
        // deliberately covered until the first in-range picture arrives.
        if (c?.style.visibility !== 'visible' && !v?.parentElement?.querySelector('[data-shot-tail]') &&
            (!v || (v.readyState < 2 && !(v.readyState === 1 && v.paused && v.seeking &&
              (audio || hasPicture(v)))))) w.__blank++
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    }, [VIDEO, bursts] as const)
    const limit = bursts ? 1 + (1024 / 48000) * FPS + 0.001 : 1.03
    const got: string[] = [], wrong: string[] = []
    const rows: [string | number, number, number][] = tool === 'VFX' ? ranges : OPTICALS
    for (let round = 0; round < 2; round++)
      for (const [id, a, b] of rows) {
        if (measure) await page.evaluate(() => { (window as Window & {shotPeaks?: number[]}).shotPeaks!.length = 0 })
        await watchEnd(page, b - 1)
        const t0 = Date.now()
        if (tool === 'VFX') await page.locator(`[data-collab-row="${id}"]`).getByText(String(id), { exact: true }).click()
        else await page.locator(`[data-optical-row="${id}"]`).dblclick()
        const e = await ended(page)
        if (measure) {
          const peaks = await page.evaluate(() => (window as Window & {shotPeaks?: number[]}).shotPeaks!.slice(-12))
          expect(peaks.length, 'control tone missing').toBeGreaterThan(5)
          expect(peaks.filter(p => p > 0.25).length, 'final 20 ms marker missing').toBeGreaterThanOrEqual(3)
          // At 48 kHz four trailing 256-sample tone blocks span one AAC packet.
          // The last 12 blocks already include at least three loud marker blocks.
          const trailing = peaks.reverse().findIndex(p => p > 0.25)
          expect(trailing, 'more than one packet of tone after the final marker').toBeLessThanOrEqual(4)
        }
        if (bursts && e.first !== a) wrong.push(`${id}: first frame ${e.first}, want ${a}`)
        if (shortShots && !e.sawCover) wrong.push(`${id}: missing shot cover probe`)
        if (shortShots && e.black) wrong.push(`${id}: black cover visible during playback or final seek`)
        if (shortShots && e.second !== a + 1) wrong.push(`${id}: next visible frame ${e.second}, want ${a + 1}, opening sample gap ${Math.round(e.openingGap)} ms, worst refresh gap ${Math.round(e.gap)} ms`)
        if (bursts && e.high !== b - 1) wrong.push(`${id}: furthest visible frame ${e.high}, want ${b - 1}`)
        const n = await picture(page)
        const later = n === b - 1 ? n : (await page.waitForTimeout(500), await picture(page))
        if (n !== b - 1 || e.rest !== b - 1 || !e.paused || e.stopped < 0 || e.far >= limit) {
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
        if (e.far >= limit) wrong.push(`${id}: played ${(e.far - 1).toFixed(2)} frames on, opening sample gap ${Math.round(e.openingGap)} ms, worst refresh gap ${Math.round(e.gap)} ms`)
        if (e.rest !== b - 1 || !e.paused) wrong.push(`${id}: left on ${e.rest}, want ${b - 1}`)
        if (n !== b - 1) wrong.push(`${id}: on screen ${n}${later === n ? '' : `, then ${later}`}, want ${b - 1}`)
      }
    const blank = await page.evaluate(() => (window as unknown as { __blank: number }).__blank)
    console.log(`WSEND ${process.env.FILM ?? ''} ${browserName} ${tool} from ${from}, ${how} [${opened} > ${arrived} > ${await engine()}] blank ${blank}: ${got.join(' | ')}`)
    // (A film with B-frames stops as it used to.)
    if (keepDecoder) expect(await video.getAttribute('data-emptied-before-shot')).toBeNull()
    if (how === 'fixed') expect(blank).toBe(0)
    if (how === 'fixed' && process.env.FILM !== 'b-frames') expect(wrong).toEqual([])
  })

test('Cut List keeps muxed AAC pictures inside the shot through a stalled Out', async ({page, browserName}) => {
  test.skip(!bursts || browserName !== 'webkit', 'Requires the WebKit combined audio and video fixture')
  const world = makeWorld({clip: APP + PREFIX + '/harness/bursts/r23976/0/playlist.m3u8'})
  const vfx = world.vfx
  const cuts = [0, 25, 60, 103, 110, 153, 177]
  world.vfx = (...args) => {
    const result = vfx(...args)
    result.import.cut_points = cuts.map(frame => START + frame)
    result.import.cut_clips = cuts.map(frame => 'Shot ' + frame)
    return result
  }
  await serveApi(page, world)
  await page.goto(PREFIX + review('?version=v3'))
  await page.locator('button[data-tab="sync"]').click()
  const video = page.locator('[data-workspace-picture] [data-stage] video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  // Include a freeze before the first playing callback can draw a short
  // shot, and one before the old 350 ms cover on a longer shot.
  for (const [index, lead, stall] of [[5, 120, 300], [3, 120, 300], [1, 120, 300],
    [3, 280, 600], [1, 450, 600], [5, 340, 600]]) {
    const start = cuts[index], out = cuts[index + 1]
    await page.locator('[data-cut-row="' + index + '"]').click()
    const frames = await video.evaluate((v: HTMLVideoElement, {index, out, fps, lead, stall}) => new Promise<number[]>((resolve) => {
      const strip = document.createElement('canvas')
      strip.width = 12
      strip.height = 1
      const ctx = strip.getContext('2d', { willReadFrequently: true })!
      const visible = () => {
        const cover = v.parentElement?.querySelector<HTMLCanvasElement>('[data-shot-tail]')
        ctx.drawImage(cover ?? v, 0, 0, 12, 1)
        const px = ctx.getImageData(0, 0, 12, 1).data
        let n = 0
        for (let i = 0; i < 12; i++) if (px[i * 4] > 128) n |= 1 << i
        return n
      }
      v.addEventListener('playing', () => {
        setTimeout(() => {
          const before = visible()
          const until = performance.now() + stall
          while (performance.now() < until) { /* hold timers and frame callbacks across Out */ }
          resolve([before, visible()])
        }, Math.max(0, (out / fps - v.currentTime) * 1000 - lead))
      }, {once: true})
      document.querySelector('[data-cut-row="' + index + '"]')!
        .dispatchEvent(new MouseEvent('dblclick', {bubbles: true, detail: 2}))
    }), {index, out, fps: FPS, lead, stall})
    for (const frame of frames) {
      expect(frame).toBeGreaterThanOrEqual(start)
      expect(frame).toBeLessThan(out)
    }
    await expect.poll(() => video.evaluate((v: HTMLVideoElement, fps) =>
      v.paused && !v.seeking && Math.floor(v.currentTime * fps), FPS)).toBe(out - 1)
  }
})
