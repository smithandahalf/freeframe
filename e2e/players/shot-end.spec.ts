import { expect, test, type Page } from '@playwright/test'

/**
 * Frame-accurate playback (fork, #386), in WebKit (Safari, the Review Mac
 * app) and Chromium, through the players' own hook on frame-numbered
 * ladders at every rate. Every check reads the picture itself: each frame
 * shows its own number in 12 bands, read off a canvas. A correct
 * `currentTime` alone passes nothing.
 *
 * A read waits for the picture to settle, then asserts it once: the test
 * never seeks again to put a picture right. How long the right frame took to
 * appear, and whether a wrong one was seen on the way, is logged (PLAYBACK
 * lines) for the before/after measurements.
 */

type Rate = { key: string; num: number; den: number; seg: number; frames: number }
const RATES: Rate[] = [
  { key: '24', num: 24, den: 1, seg: 48, frames: 288 },
  { key: '23976', num: 24000, den: 1001, seg: 48, frames: 287 },
  { key: '25', num: 25, den: 1, seg: 50, frames: 300 },
  { key: '2997', num: 30000, den: 1001, seg: 60, frames: 359 },
  { key: '30', num: 30, den: 1, seg: 60, frames: 360 },
  { key: '5994', num: 60000, den: 1001, seg: 120, frames: 719 },
  { key: '60', num: 60, den: 1, seg: 120, frames: 720 },
]
const rate = (key: string) => RATES.find((r) => r.key === key)!
/** The middle of frame f: where the players aim a seek. */
const mid = (r: Rate, f: number) => ((f + 0.5) * r.den) / r.num

const ENGINE = process.env.PLAYBACK_ENGINE === 'previous' ? 'previous' : 'current'

async function open(page: Page, r: Rate, opts: { start?: number; panes?: number; steady?: boolean } = {}) {
  if (ENGINE === 'previous') {
    await page.addInitScript(() => window.localStorage.setItem('ff-playback-engine', 'previous'))
  }
  // For a wrong seek's report: when it finished, and whether its data was there.
  await page.addInitScript(() => {
    const list: string[] = ((window as unknown as { __seekLog: string[] }).__seekLog = [])
    for (const type of ['seeking', 'seeked']) {
      document.addEventListener(type, (e) => {
        const v = e.target as HTMLVideoElement
        const has = [...Array(v.buffered.length)].some((_, i) => v.buffered.start(i) <= v.currentTime && v.currentTime < v.buffered.end(i))
        list.push(`${type}@${v.currentTime.toFixed(4)}${has ? '' : '(no data)'}+${Math.round(performance.now())}`)
      }, true)
    }
  })
  const q = new URLSearchParams({ rate: r.key })
  if (opts.start !== undefined) q.set('start', String(opts.start))
  if (opts.panes) q.set('panes', String(opts.panes))
  if (opts.steady) q.set('steady', '1')
  const t0 = Date.now()
  await page.goto(`/harness/playback?${q}`)
  // The first frame on screen: the picture readable at all (not black).
  const first = await page.evaluate(() => {
    const started = performance.now()
    return new Promise<{ ms: number; engine: string }>((resolve) => {
      const tick = () => {
        const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')
        if (v && v.readyState >= 2 && !v.seeking) {
          resolve({ ms: performance.now() - started, engine: v.dataset.engine ?? '?' })
          return
        }
        requestAnimationFrame(tick)
      }
      tick()
    })
  })
  return { engine: first.engine, firstFrameMs: Date.now() - t0 }
}

/**
 * Reads pane i's picture every animation frame until it shows `want` and
 * has stopped changing, or 8 s pass. Returns the last frame read, the time
 * from the start to the right frame, and any other frames seen on the way.
 */
async function settle(page: Page, want: number | null, pane = 0, cap = 8000) {
  return page.evaluate(
    ({ want, pane, cap }) => {
      const v = document.querySelector<HTMLVideoElement>(`[data-testid="video-${pane}"]`)!
      const c = document.createElement('canvas')
      c.width = 384
      c.height = 64
      const g = c.getContext('2d', { willReadFrequently: true })!
      const read = () => {
        g.drawImage(v, 0, 0, 384, 64)
        const px = g.getImageData(0, 24, 384, 1).data
        let n = 0
        for (let b = 0; b < 12; b++) if (px[Math.floor(((b + 0.5) * 384) / 12) * 4] > 128) n |= 1 << b
        return n
      }
      const started = performance.now()
      const seen: number[] = []
      let rightAt: number | null = null
      let last = -1
      let stable = 0
      return new Promise<{ shown: number; ms: number | null; seen: number[]; time: number; paused: boolean }>((resolve) => {
        const tick = () => {
          const shown = v.readyState >= 2 ? read() : -1
          if (shown !== last) {
            stable = 0
            if (shown >= 0 && !seen.includes(shown)) seen.push(shown)
          } else stable++
          last = shown
          if (want !== null && shown === want && rightAt === null) rightAt = performance.now() - started
          const done = !v.seeking && stable >= 6 && (want === null || shown === want)
          if (done || performance.now() - started > cap) {
            resolve({ shown, ms: rightAt, seen: seen.filter((f) => f !== want), time: v.currentTime, paused: v.paused })
            return
          }
          requestAnimationFrame(tick)
        }
        tick()
      })
    },
    { want, pane, cap },
  )
}

const pb = (page: Page, pane: number, call: string, ...args: unknown[]) =>
  page.evaluate(
    ({ pane, call, args }) => {
      const api = (window as unknown as { __pb: Record<string, (...a: unknown[]) => void>[] }).__pb[pane]
      api[call](...args)
    },
    { pane, call, args },
  )

async function seekTo(page: Page, r: Rate, f: number, pane = 0) {
  await pb(page, pane, 'seek', mid(r, f))
  return settle(page, f, pane)
}

/**
 * The frame on the actual screen: a screenshot of the player, read the same
 * way. A canvas gets the frame Safari last reported, which on a paused seek
 * can be one behind the one on screen (seen on a Mac, compared by pixels).
 */
async function onScreen(page: Page, pane = 0, video = `[data-testid="video-${pane}"]`): Promise<number> {
  const png = (await page.locator(video).screenshot()).toString('base64')
  return page.evaluate(async (b64) => {
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = 384
    c.height = 64
    const g = c.getContext('2d')!
    g.drawImage(img, 0, 0, 384, 64)
    const px = g.getImageData(0, 24, 384, 1).data
    let n = 0
    for (let b = 0; b < 12; b++) if (px[Math.floor(((b + 0.5) * 384) / 12) * 4] > 128) n |= 1 << b
    return n
  }, png)
}

/** The frame guard's last few checks (hls.js only), for a wrong seek's report. */
const guardLog = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __ffFrameChecks?: { target: number; presented: number; wrong: boolean; corrected: boolean; gaveUp: boolean }[] }
    const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
    const b = [...Array(v.buffered.length)].map((_, i) => `${v.buffered.start(i).toFixed(3)}-${v.buffered.end(i).toFixed(3)}`).join(',')
    const checks = (w.__ffFrameChecks ?? []).slice(-3).map((c) => `t ${c.target.toFixed(4)} p ${c.presented.toFixed(4)}${c.wrong ? ' WRONG' : ''}${c.corrected ? ' corrected' : ''}${c.gaveUp ? ' gaveUp' : ''}`)
    const events = ((window as unknown as { __seekLog?: string[] }).__seekLog ?? []).slice(-8).join(' ')
    return `${checks.join('; ') || 'no checks'} | ${events} | time ${v.currentTime.toFixed(4)} buffered ${b} seeking ${v.seeking}`
  })

async function ready(page: Page, pane = 0) {
  await expect
    .poll(() => page.evaluate((i) => {
      const v = document.querySelector<HTMLVideoElement>(`[data-testid="video-${i}"]`)
      return !!v && v.readyState >= 2 && Number.isFinite(v.duration) && v.duration > 0
    }, pane), { timeout: 20_000 })
    .toBe(true)
}

function log(browser: string, label: string, rows: string[]) {
  console.log(`PLAYBACK [${browser}] [${ENGINE}] ${label}\n  ${rows.join('\n  ')}`)
}

// ── Seeks, at every rate ───────────────────────────────────────────────────

/**
 * Double-clicks a row: two clicks (each a seek to the shot's first frame's
 * middle, as a click on a row is), then the section. Records every frame
 * presented from that seek until it pauses (the picture read at each
 * requestVideoFrameCallback), then the frame it rests on.
 */
async function playShot(page: Page, r: Rate, a: number, b: number, opts: { clicks?: boolean; hiccupAt?: number } = {}) {
  const before = await onScreen(page)
  const got = await page.evaluate(
    ({ a, b, num, den, clicks, hiccupAt }) =>
      new Promise<{ frames: number[]; restTime: number; paused: boolean; events: string[] }>((resolve) => {
        const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
        const events: string[] = []
        const t0 = performance.now()
        const note = (e: Event) => events.push(`${(performance.now() - t0).toFixed(0)} ${e.type} ${v.currentTime.toFixed(4)}`)
        const kinds = ['seeking', 'seeked', 'play', 'playing', 'pause']
        for (const k of kinds) v.addEventListener(k, note)
        const api = (window as unknown as { __pb: { seek: (t: number) => void; section: (a: number, b: number, fps: number) => void }[] }).__pb[0]
        const c = document.createElement('canvas')
        c.width = 384
        c.height = 64
        const g = c.getContext('2d', { willReadFrequently: true })!
        const read = () => {
          g.drawImage(v, 0, 0, 384, 64)
          const px = g.getImageData(0, 24, 384, 1).data
          let n = 0
          for (let bit = 0; bit < 12; bit++) if (px[Math.floor(((bit + 0.5) * 384) / 12) * 4] > 128) n |= 1 << bit
          return n
        }
        type VF = HTMLVideoElement & { requestVideoFrameCallback: (cb: () => void) => number }
        const frames: number[] = []
        let done = false
        const onFrame = () => {
          if (done) return
          frames.push(read())
          ;(v as VF).requestVideoFrameCallback(onFrame)
        }
        const fps = num / den
        const startA = (a * den) / num
        const endB = (b * den) / num
        // A double-click: two clicks (each picks the row: a seek to its first
        // frame's middle), then the double-click itself.
        if (clicks) {
          api.seek(startA + 0.5 / fps)
          api.seek(startA + 0.5 / fps)
        }
        // From the double-click's seek on: every frame presented after it
        // (a frame can be presented before `seeked`, so from now).
        ;(v as VF).requestVideoFrameCallback(onFrame)
        api.section(startA, endB, fps)
        const started = performance.now()
        // A transient stall early in the shot: the page busy for 250 ms,
        // so frames are dropped, then normal playback again.
        if (hiccupAt !== undefined) {
          setTimeout(() => {
            const until = performance.now() + 250
            while (performance.now() < until) {
              /* busy */
            }
          }, hiccupAt)
        }
        const wait = () => {
          const settled = v.paused && !v.seeking && performance.now() - started > 300
          if (settled || performance.now() - started > 15000) {
            setTimeout(() => {
              done = true
              for (const k of kinds) v.removeEventListener(k, note)
              resolve({ frames, restTime: v.currentTime, paused: v.paused, events })
            }, 250)
            return
          }
          requestAnimationFrame(wait)
        }
        requestAnimationFrame(wait)
      }),
    { a, b, num: r.num, den: r.den, clicks: !!opts.clicks, hiccupAt: opts.hiccupAt },
  )
  const rest = await onScreen(page)
  // The picture from before the clicks can be reported again until the
  // shot's first: not a frame of the shot's, nor a flash of another.
  let i = 0
  // (A canvas can read it one frame behind the screen; never skipped where
  // that would be the frame just before the shot, the flash being tested for.)
  const old = (f: number) => (f === before || f === before - 1) && f !== a && f !== a - 1
  while (i < got.frames.length && old(got.frames[i])) i++
  const frames = got.frames.slice(i)
  // A one-frame shot can have nothing newly reported: what's on screen is its frame.
  return { ...got, frames: frames.length ? frames : [rest], rest }
}

function checkShot(r: Rate, a: number, b: number, got: { frames: number[]; rest: number; restTime: number; paused: boolean; events: string[] }, wrong: string[], label: string) {
  const before = wrong.length
  const seen = got.frames.filter((f, i) => i === 0 || f !== got.frames[i - 1])
  const outside = seen.filter((f) => f < a || f >= b)
  if (seen[0] !== a) wrong.push(`${label}: first frame presented ${seen[0]}, want ${a}`)
  if (outside.length) wrong.push(`${label}: showed frames outside [${a}, ${b - 1}]: ${outside.join(',')}`)
  if (got.rest !== b - 1) wrong.push(`${label}: rests on ${got.rest}, want ${b - 1}`)
  if (Math.floor((got.restTime * r.num) / r.den + 1e-6) !== b - 1) wrong.push(`${label}: rests at time ${got.restTime.toFixed(4)}, not in frame ${b - 1}`)
  if (!got.paused) wrong.push(`${label}: still playing`)
  const line = `${label}: ${seen.slice(0, 4).join(',')}${seen.length > 8 ? ' … ' : ','}${seen.slice(-3).join(',')} rest ${got.rest}`
  // When it's wrong, everything: each frame presented and the element's events.
  return wrong.length > before ? `${line}\n      frames ${got.frames.join(',')}\n      events ${got.events.join(' | ')}` : line
}


type End = { ok: boolean; pausedIn: number; hold: number; far: number; first: number; closed: boolean }
/** By the clock and the element's events alone: nothing is read off the picture. */
const clockShot = (page: Page, r: Rate, a: number, b: number, load: string) =>
  page.evaluate(({ a, b, num, den, load }) => new Promise<End>((resolve) => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
    const api = (window as unknown as { __pb: { seek: (t: number) => void; section: (a: number, b: number, fps: number) => void }[] }).__pb[0]
    const own = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!.get!
    const at = () => (own.call(v) * num) / den - (b - 1)
    const fps = num / den
    let far = -99, pausedAt = 0, pausedIn = 0, playedAt = 0
    const t0 = performance.now()
    const busy = (ms: number) => { const to = performance.now() + ms; while (performance.now() < to) { /* held up */ } }
    const every = load === 'busy' ? setInterval(() => busy(45), 250) : 0
    const poll = setInterval(() => { if (playedAt && !v.paused) far = Math.max(far, at()) }, 3)
    const onPlay = () => { playedAt = performance.now(); if (load === 'frozen') setTimeout(() => busy(300), Math.max(0, ((b - a) / fps) * 1000 - 120)) }
    const onPause = () => { if (playedAt) { pausedAt = performance.now(); pausedIn = at(); far = Math.max(far, pausedIn) } }
    v.addEventListener('play', onPlay); v.addEventListener('pause', onPause)
    api.seek((a + 0.5) / fps); api.section(a / fps, b / fps, fps)
    let seekedAt = 0
    const onSeeked = () => { if (pausedAt) seekedAt = performance.now() }
    v.addEventListener('seeked', onSeeked)
    const done = () => {
      if ((pausedAt && performance.now() - pausedAt > 700) || performance.now() - t0 > 9000) {
        clearInterval(every); clearInterval(poll)
        for (const [k, f] of [['play', onPlay], ['pause', onPause], ['seeked', onSeeked]] as const) v.removeEventListener(k, f)
        const rest = (v.currentTime * num) / den
        return resolve({ ok: v.paused && Math.floor(rest + 1e-4) === b - 1, pausedIn, hold: pausedIn < 0 ? seekedAt - pausedAt : 0, far, first: playedAt - t0, closed: false })
      }
      setTimeout(done, 20)
    }
    done()
  }), { a, b, num: r.num, den: r.den, load })

for (const fence of [false, true])
  for (const key of ['23976', '24', '25', '2997', '5994'])
    test(`${fence ? 'fence' : 'now'} ${key}`, async ({ page, browserName }) => {
      test.setTimeout(280_000)
      if (fence) await page.addInitScript(() => window.localStorage.setItem('ff-fence', 'webkit'))
      const r = rate(key)
      const S = r.seg
      await open(page, r, { start: 10 })
      await page.waitForTimeout(1500)
      for (const load of ['quiet', 'busy', 'frozen']) {
        const got: End[] = []
        for (let i = 0; i < 12; i++) {
          const n = [5, 10, 24, 48][i % 4]
          const a = S * (1 + (i % 3)) + 7 * i - 5
          got.push(await clockShot(page, r, a, a + n, load))
        }
        const early = got.filter((g) => g.pausedIn < 0)
        console.log(`END ${browserName} ${fence ? 'fence' : 'now  '} ${key} ${load}: early ${early.length}/12 held ${early.map((g) => Math.round(g.hold)).join(',') || '-'} ms; into next shot ${got.filter((g) => g.far >= 1.02).length}; not on last ${got.filter((g) => !g.ok).length}; start ${Math.round(got.map((g) => g.first).sort((x, y) => x - y)[6])} ms; paused at ${got.map((g) => g.pausedIn.toFixed(2)).join(' ')}`)
      }
      // The pictures themselves.
      const wrong: string[] = [], rows: string[] = []
      for (const [a, b] of [[S - 10, S + 12], [2 * S, 2 * S + 15], [S + 1, S + 9], [4 * S + 3, 4 * S + 4], [3 * S - 2, 3 * S + 1]] as [number, number][])
        rows.push(checkShot(r, a, b, await playShot(page, r, a, b, { clicks: true }), wrong, `${a}-${b - 1}`))
      console.log(`PIX ${browserName} ${fence ? 'fence' : 'now  '} ${key}: wrong ${wrong.length}\n   ${rows.join('\n   ')}`)
    })
