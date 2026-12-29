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

for (const r of RATES) {
  test(`${r.key}: restored playhead, back into an unbuffered segment, boundaries, first and last`, async ({ page, browserName }) => {
    const S = r.seg
    const start = S + Math.floor(S / 2)
    const opened = await open(page, r, { start })
    await ready(page)
    const rows: string[] = [`engine ${opened.engine}, first frame ${opened.firstFrameMs} ms`]
    const restored = await settle(page, start)
    rows.push(`restored want ${start} shown ${restored.shown} after ${restored.ms?.toFixed(0)} ms`)
    const wrong: string[] = []
    if (restored.shown !== start) wrong.push(`restored: want ${start} shown ${restored.shown}`)
    // Back across the boundary into segment 1 (not buffered), then forward
    // over it, the first frame, a far jump, an immediate step back across a
    // boundary, and the last frame.
    const targets = [S - 2, S - 1, S, S + 1, 0, 5 * S + 1, 5 * S, 5 * S - 1, 4 * S - 1, r.frames - 1, 3]
    for (const f of targets) {
      const got = await seekTo(page, r, f)
      rows.push(`${got.shown === f ? 'ok   ' : 'WRONG'} want ${f} shown ${got.shown} in ${got.ms === null ? '-' : got.ms.toFixed(0)} ms${got.seen.length ? ` (also saw ${got.seen.join(',')})` : ''}`)
      if (got.shown !== f) {
        wrong.push(`want ${f} shown ${got.shown}`)
        rows.push(`      guard: ${await guardLog(page)}`)
      }
    }
    log(browserName, `seeks ${r.key}`, rows)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}

// ── The #386 cases, exactly ─────────────────────────────────────────────────

// The investigation's sequence, unchanged: opened 22 frames into the second
// segment, then back across the boundary, forward over it, back again, near
// the start, forward far, and back across it once more.
for (const key of ['23976', '24', '25']) {
  test(`${key}: the #386 sequence through the player`, async ({ page, browserName }) => {
    const r = rate(key)
    const S = r.seg
    await open(page, r, { start: S + 22 })
    await ready(page)
    const rows: string[] = []
    const wrong: string[] = []
    const opened = await settle(page, S + 22)
    if (opened.shown !== S + 22) wrong.push(`opened on ${opened.shown}`)
    for (const f of [S - 2, S - 1, S, S + 1, S - 2, 3, S + 22, S - 1]) {
      const got = await seekTo(page, r, f)
      rows.push(`${got.shown === f ? 'ok   ' : 'WRONG'} want ${f} shown ${got.shown}${got.seen.length ? ` (also saw ${got.seen.join(',')})` : ''}`)
      if (got.shown !== f) {
        wrong.push(`want ${f} shown ${got.shown}`)
        rows.push(`      guard: ${await guardLog(page)}`)
      }
    }
    log(browserName, `#386 ${key}`, rows)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}

// ── Stepping back frame by frame across boundaries ─────────────────────────

for (const key of ['24', '23976', '25', '5994']) {
  test(`${key}: far jump, then frame steps back across two boundaries`, async ({ page, browserName }) => {
    const r = rate(key)
    await open(page, r)
    await ready(page)
    const rows: string[] = []
    const wrong: string[] = []
    // Straight to near the end, then step back over the segment boundary
    // below it and the one below that: neither buffered.
    let f = 5 * r.seg + 2
    let got = await seekTo(page, r, f)
    if (got.shown !== f) wrong.push(`jump want ${f} shown ${got.shown}`)
    for (let i = 0; i < r.seg + 6; i++) {
      f--
      // A step is made as the transport makes it: the next seek as soon as
      // the last one has been asked for (no waiting for the picture).
      await pb(page, 0, 'seek', mid(r, f))
      if (f % r.seg === r.seg - 1 || f % r.seg === 0 || f % r.seg === r.seg - 2) {
        got = await settle(page, f)
        rows.push(`${got.shown === f ? 'ok   ' : 'WRONG'} step to ${f} shown ${got.shown} in ${got.ms?.toFixed(0) ?? '-'} ms`)
        if (got.shown !== f) wrong.push(`step want ${f} shown ${got.shown}`)
      }
    }
    got = await settle(page, f)
    if (got.shown !== f) wrong.push(`end want ${f} shown ${got.shown}`)
    log(browserName, `steps ${key}`, rows)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}

// ── Rapid scrubbing ────────────────────────────────────────────────────────

for (const key of ['24', '23976', '2997', '60']) {
  test(`${key}: rapid scrub both ways lands on the last frame asked for`, async ({ page, browserName }) => {
    const r = rate(key)
    await open(page, r, { start: 2 * r.seg + 5 })
    await ready(page)
    const rows: string[] = []
    const wrong: string[] = []
    for (const [from, to] of [[2 * r.seg + 5, 5 * r.seg + 9], [5 * r.seg + 9, r.seg - 3], [r.seg - 3, 3 * r.seg - 1]]) {
      // A drag: a seek every animation frame, as the progress bar sends them.
      const t0 = Date.now()
      await page.evaluate(
        ({ from, to, num, den }) =>
          new Promise<void>((resolve) => {
            const api = (window as unknown as { __pb: { seek: (t: number) => void }[] }).__pb[0]
            const steps = 30
            let i = 0
            const tick = () => {
              const f = Math.round(from + ((to - from) * i) / steps)
              api.seek(((f + 0.5) * den) / num)
              if (++i > steps) return resolve()
              requestAnimationFrame(tick)
            }
            tick()
          }),
        { from, to, num: r.num, den: r.den },
      )
      const got = await settle(page, to)
      rows.push(`${got.shown === to ? 'ok   ' : 'WRONG'} scrub ${from}→${to} shown ${got.shown}, ${got.ms?.toFixed(0) ?? '-'} ms after release (drag ${Date.now() - t0} ms)`)
      if (got.shown !== to) wrong.push(`scrub to ${to} shown ${got.shown}`)
    }
    log(browserName, `scrub ${key}`, rows)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}

// ── Playing ────────────────────────────────────────────────────────────────

for (const key of ['24', '25', '5994']) {
  test(`${key}: seeking while playing, then pausing, shows the paused frame`, async ({ page, browserName }) => {
    const r = rate(key)
    await open(page, r, { start: 2 * r.seg + 10 })
    await ready(page)
    const rows: string[] = []
    const wrong: string[] = []
    await pb(page, 0, 'play')
    await expect.poll(() => page.evaluate(() => !document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!.paused)).toBe(true)
    // Back into the unbuffered segment while playing: the first picture
    // after the seek is the frame sought (or the one after, if a frame was
    // due meanwhile), not the next segment's first. Then play on a little.
    const firstAfter = await page.evaluate(
      ({ t }) =>
        new Promise<number>((resolve) => {
          const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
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
          type VF = HTMLVideoElement & { requestVideoFrameCallback: (cb: () => void) => number }
          v.addEventListener('seeked', () => (v as VF).requestVideoFrameCallback(() => resolve(read())), { once: true })
          ;(window as unknown as { __pb: { seek: (t: number) => void }[] }).__pb[0].seek(t)
        }),
      { t: mid(r, r.seg - 3) },
    )
    rows.push(`seek to ${r.seg - 3} while playing: first picture ${firstAfter}`)
    if (firstAfter < r.seg - 3 || firstAfter > r.seg - 1) wrong.push(`seek to ${r.seg - 3} while playing first showed ${firstAfter}`)
    await page.waitForTimeout(600)
    await pb(page, 0, 'pause')
    const paused = await settle(page, null)
    const want = Math.floor((paused.time * r.num) / r.den + 1e-6)
    if (paused.shown <= r.seg - 3) wrong.push(`didn't play on from ${r.seg - 3}: picture ${paused.shown}`)
    // Where a pause leaves the picture against the element's time: logged
    // (PAUSE lines), not asserted here. It isn't a seek; see the PR.
    console.log(`PAUSE [${browserName}] [${ENGINE}] ${key}: time ${paused.time.toFixed(4)} = frame ${want}, picture ${paused.shown} (${paused.shown - want >= 0 ? '+' : ''}${paused.shown - want})`)
    rows.push(`paused at ${paused.time.toFixed(4)} (frame ${want}) shown ${paused.shown}`)
    // Then a paused seek and a play from there.
    const got = await seekTo(page, r, 4 * r.seg - 1)
    if (got.shown !== 4 * r.seg - 1) wrong.push(`paused seek shown ${got.shown}`)
    log(browserName, `playing ${key}`, rows)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}

// ── Quality ────────────────────────────────────────────────────────────────

for (const key of ['24', '25']) {
  test(`${key}: switching quality keeps the frame, play state, rate and volume`, async ({ page, browserName }) => {
    const r = rate(key)
    const opened = await open(page, r, { start: r.seg + 7 })
    await ready(page)
    const rows: string[] = []
    const wrong: string[] = []
    const state = () => page.evaluate(() => {
      const s = (window as unknown as { __pbState: Record<string, unknown>[] }).__pbState[0]
      const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
      return { ...s, paused: v.paused, rate: v.playbackRate, volume: v.volume, muted: v.muted, time: v.currentTime, w: v.videoWidth, h: v.videoHeight }
    }) as Promise<{ qualityLevels: { label: string }[]; currentQuality: number; selectedQuality: number; paused: boolean; rate: number; volume: number; muted: boolean; time: number; w: number; h: number }>
    await expect.poll(async () => (await state()).qualityLevels.length).toBe(2)
    const s0 = await state()
    // Each engine lists the renditions in its own order: find them by name.
    const low = s0.qualityLevels.findIndex((l) => l.label === '32p')
    const high = s0.qualityLevels.findIndex((l) => l.label === '64p')
    rows.push(`levels ${s0.qualityLevels.map((l) => l.label).join(', ')}; auto showing ${s0.currentQuality}`)
    if (low < 0 || high < 0) wrong.push(`levels ${s0.qualityLevels.map((l) => l.label).join(', ')}`)
    // An Auto resolution is either right or not shown.
    if (s0.currentQuality !== -1) {
      const label = s0.qualityLevels[s0.currentQuality]?.label
      if (label !== `${s0.h}p`) wrong.push(`auto says ${label} but picture is ${s0.w}x${s0.h}`)
    }
    // Paused: the frame stays.
    const f = r.seg + 3
    let got = await seekTo(page, r, f)
    if (got.shown !== f) wrong.push(`before switch shown ${got.shown}`)
    await page.evaluate(() => {
      const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
      v.volume = 0.4
    })
    await pb(page, 0, 'setPlaybackRate', 1.5)
    await pb(page, 0, 'setQuality', low)
    got = await settle(page, f)
    let s = await state()
    rows.push(`low, paused: shown ${got.shown} in ${got.ms?.toFixed(0) ?? '-'} ms, ${s.w}x${s.h}, paused ${s.paused}, rate ${s.rate}, volume ${s.volume}, muted ${s.muted}, selected ${s.selectedQuality}, showing ${s.currentQuality}`)
    if (got.shown !== f) wrong.push(`after switch to low shown ${got.shown}`)
    if (!s.paused) wrong.push('started playing after a paused switch')
    if (s.rate !== 1.5) wrong.push(`rate ${s.rate}`)
    if (Math.abs(s.volume - 0.4) > 1e-6 || !s.muted) wrong.push(`volume ${s.volume} muted ${s.muted}`)
    if (s.selectedQuality !== low) wrong.push(`selected ${s.selectedQuality}`)
    // Safari's own player redraws the paused frame from the new rendition;
    // hls.js shows it from the next frame presented (checked below, playing).
    if (opened.engine === 'native') await expect.poll(async () => (await state()).h, { timeout: 10_000 }).toBe(32)
    // Back to Auto, then a switch while playing.
    await pb(page, 0, 'setQuality', -1)
    got = await settle(page, f)
    if (got.shown !== f) wrong.push(`after back to auto shown ${got.shown}`)
    await pb(page, 0, 'play')
    await page.waitForTimeout(400)
    await pb(page, 0, 'setQuality', high)
    await expect.poll(async () => (await state()).paused, { timeout: 10_000 }).toBe(false)
    await page.waitForTimeout(400)
    await pb(page, 0, 'pause')
    const p = await settle(page, null)
    s = await state()
    const want = Math.floor((p.time * r.num) / r.den + 1e-6)
    rows.push(`switched while playing: playing on, paused at frame ${want} (picture ${p.shown}; see PAUSE)`)
    if (p.shown <= f || want <= f) wrong.push(`didn't play on from ${f} (time ${want}, picture ${p.shown})`)
    // A paused seek after it: exact.
    got = await seekTo(page, r, f + 2)
    if (got.shown !== f + 2) wrong.push(`paused seek after the switch shown ${got.shown}`)
    if (s.rate !== 1.5) wrong.push(`rate after playing switch ${s.rate}`)
    log(browserName, `quality ${key}`, rows)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}

// ── Compare: two panes on one time ─────────────────────────────────────────

test('24: Compare panes land on the same frame', async ({ page, browserName }) => {
  const r = rate('24')
  await open(page, r, { panes: 2, start: r.seg + 20 })
  await ready(page, 0)
  await ready(page, 1)
  const rows: string[] = []
  const wrong: string[] = []
  for (const f of [r.seg - 1, 4 * r.seg + 2, 4 * r.seg - 1, 10]) {
    await pb(page, 0, 'seek', mid(r, f))
    await pb(page, 1, 'seek', mid(r, f))
    const a = await settle(page, f, 0)
    const b = await settle(page, f, 1)
    rows.push(`want ${f}: left ${a.shown}, right ${b.shown}`)
    if (a.shown !== f || b.shown !== f) wrong.push(`want ${f}: ${a.shown} / ${b.shown}`)
  }
  log(browserName, 'compare 24', rows)
  expect(wrong, rows.join('\n')).toEqual([])
})

// ── Quick Look (steady) ────────────────────────────────────────────────────

test('24: Quick Look opens on its frame and seeks back correctly', async ({ page, browserName }) => {
  const r = rate('24')
  await open(page, r, { steady: true, start: 3 * r.seg + 4 })
  await ready(page)
  const rows: string[] = []
  const wrong: string[] = []
  const first = await settle(page, 3 * r.seg + 4)
  if (first.shown !== 3 * r.seg + 4) wrong.push(`opened on ${first.shown}`)
  // Never black and never a garbled (green) frame: a read of a frame number
  // in range is a clean picture.
  for (const f of [3 * r.seg - 1, 2 * r.seg - 2, 3 * r.seg + 4]) {
    const got = await seekTo(page, r, f)
    rows.push(`want ${f} shown ${got.shown}`)
    if (got.shown !== f) {
      wrong.push(`want ${f} shown ${got.shown}`)
      rows.push(`      guard: ${await guardLog(page)}`)
    }
  }
  log(browserName, 'quick look 24', rows)
  expect(wrong, rows.join('\n')).toEqual([])
})

// ── Measurements: loading, requests, memory ────────────────────────────────

test('24: measurements (first frame, restored start, requests, open/close)', async ({ page, browserName }) => {
  const r = rate('24')
  const requests: string[] = []
  page.on('request', (q) => {
    const u = new URL(q.url())
    if (u.pathname.includes('/harness/ladder/')) requests.push(u.pathname.replace('/harness/ladder/r24/', ''))
  })
  const fresh = await open(page, r)
  await ready(page)
  const atStart = await settle(page, 0)
  const openSegs = requests.filter((u) => u.endsWith('.m4s'))
  requests.length = 0
  const restored = await (async () => {
    const t0 = Date.now()
    await page.goto(`/harness/playback?rate=24&start=${4 * r.seg + 3}`)
    await page.locator('[data-testid="video-0"]').waitFor({ state: 'attached' })
    const got = await settle(page, 4 * r.seg + 3)
    return { ms: Date.now() - t0, shown: got.shown }
  })()
  const segs = requests.filter((u) => u.endsWith('.m4s'))
  const dupes = segs.filter((u, i) => segs.indexOf(u) !== i)
  // A scrub across the film: what it costs in segments.
  requests.length = 0
  await ready(page)
  for (const f of [10, 2 * r.seg, 5 * r.seg + 1, r.seg - 1]) await seekTo(page, r, f)
  const scrubSegs = requests.filter((u) => u.endsWith('.m4s'))
  // Open and close ten times.
  const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : null
  await cdp?.send('Performance.enable')
  const heap = async () => {
    if (!cdp) return null
    await cdp.send('HeapProfiler.collectGarbage')
    const { metrics } = await cdp.send('Performance.getMetrics')
    const m = (n: string) => metrics.find((x: { name: string; value: number }) => x.name === n)?.value ?? 0
    return `${(m('JSHeapUsedSize') / 1e6).toFixed(1)} MB heap, ${m('Nodes')} nodes, ${m('JSEventListeners')} listeners`
  }
  const before = await heap()
  for (let i = 0; i < 10; i++) {
    await page.evaluate(() => (window as unknown as { __pbMount: (on: boolean) => void }).__pbMount(false))
    await page.evaluate(() => (window as unknown as { __pbMount: (on: boolean) => void }).__pbMount(true))
    await ready(page)
  }
  await page.evaluate(() => (window as unknown as { __pbMount: (on: boolean) => void }).__pbMount(false))
  const after = await heap()
  const videos = await page.evaluate(() => document.querySelectorAll('video').length)
  log(browserName, 'measurements 24', [
    `engine ${fresh.engine}; first frame ${fresh.firstFrameMs} ms (shown ${atStart.shown})`,
    `restored playhead to frame ${4 * r.seg + 3}: on screen in ${restored.ms} ms (shown ${restored.shown})`,
    `segments to show the first frame: ${openSegs.length} (${openSegs.join(' ')})`,
    `segments for the restored open: ${segs.length} (${segs.join(' ')}), repeated ${dupes.length}`,
    `segments for 4 seeks: ${scrubSegs.length} (${scrubSegs.join(' ')})`,
    `before / after 10 opens and closes: ${before ?? 'n/a (WebKit)'} / ${after ?? 'n/a (WebKit)'}; <video> left: ${videos}`,
  ])
  expect(atStart.shown).toBe(0)
  expect(restored.shown).toBe(4 * r.seg + 3)
  expect(videos).toBe(0)
})

// ── Double-clicked rows: playSection (Cut List, Opticals, Picture tabs) ─────

/**
 * Probe (logged, not asserted): a paused seek to an edit point itself, the
 * frame's exact start as the Cut List computes it (frame / fps), against a
 * seek to the frame's middle. The old double-click seeked to the edit point.
 */
for (const key of ['24', '23976', '25']) {
  test(`${key}: probe: a seek to the edit point itself vs the frame's middle`, async ({ page, browserName }) => {
    const r = rate(key)
    await open(page, r, { start: 3 })
    await ready(page)
    let edgeWrong: string[] = []
    let midWrong: string[] = []
    for (const f of [13, 40, 47, 52, 95, 141, 190, 233, 271]) {
      await pb(page, 0, 'seek', (f * r.den) / r.num)
      // A measurement: 1.5 s each at most, so a wrong frame doesn't time it out.
      const e = await settle(page, f, 0, 1500)
      if (e.shown !== f) edgeWrong.push(`${f}→${e.shown}`)
      await pb(page, 0, 'seek', mid(r, f))
      const m = await settle(page, f, 0, 1500)
      if (m.shown !== f) midWrong.push(`${f}→${m.shown}`)
    }
    console.log(`BOUNDARY [${browserName}] [${ENGINE}] ${key}: at the edit point wrong ${edgeWrong.length}/9 (${edgeWrong.join(' ') || '-'}); at the middle wrong ${midWrong.length}/9 (${midWrong.join(' ') || '-'})`)
    edgeWrong = []
    midWrong = []
  })
}

/**
 * Double-clicks a row: two clicks (each a seek to the shot's first frame's
 * middle, as a click on a row is), then the section. Records every frame
 * presented from that seek until it pauses (the picture read at each
 * requestVideoFrameCallback), then the frame it rests on.
 */
async function playShot(page: Page, r: Rate, a: number, b: number, opts: { clicks?: boolean; hiccupAt?: number } = {}) {
  const got = await page.evaluate(
    ({ a, b, num, den, clicks, hiccupAt }) =>
      new Promise<{ frames: number[]; restTime: number; paused: boolean; events: string[]; before: number; playing: boolean; atPlay: number | null }>((resolve) => {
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
          // A held picture covers the decoder while combined audio finishes.
          const still = v.nextElementSibling
          g.drawImage(still instanceof HTMLCanvasElement && still.hasAttribute('data-shot-tail') ? still : v, 0, 0, 384, 64)
          const px = g.getImageData(0, 24, 384, 1).data
          let n = 0
          for (let bit = 0; bit < 12; bit++) if (px[Math.floor(((bit + 0.5) * 384) / 12) * 4] > 128) n |= 1 << bit
          return n
        }
        type VF = HTMLVideoElement & { requestVideoFrameCallback: (cb: () => void) => number }
        const frames: number[] = []
        // What's on screen as it's clicked: read here, in the same breath. Read
        // from outside, a player that was playing had moved on by the click.
        const before = read()
        const playing = !v.paused
        // The picture as it starts to play. Safari's engine doesn't report one
        // it drew while paused, so the frames reported can't say whether the
        // shot's first was on screen: this does.
        let atPlay: number | null = null
        const onPlay = () => {
          atPlay ??= read()
        }
        v.addEventListener('play', onPlay)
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
          // Over only once it has played (one frame doesn't): its first picture
          // can take longer to come than this waits.
          const settled = v.paused && !v.seeking && performance.now() - started > 300 && (atPlay !== null || b - a <= 1)
          if (settled || performance.now() - started > 15000) {
            setTimeout(() => {
              done = true
              for (const k of kinds) v.removeEventListener(k, note)
              v.removeEventListener('play', onPlay)
              resolve({ frames, restTime: v.currentTime, paused: v.paused, events, before, playing, atPlay })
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
  // Playing, a frame already on its way to the screen as it's clicked still
  // comes: at most 50 ms on, never one of the new shot's or next to it, and
  // only before anything else has been seen.
  const { before } = got
  const on = got.playing ? Math.max(1, Math.round((0.05 * r.num) / r.den)) : 0
  const old = (f: number) =>
    ((f === before || f === before - 1) && f !== a && f !== a - 1) || (f > before && f <= before + on && (f < a - 1 || f > b))
  while (i < got.frames.length && old(got.frames[i])) i++
  const frames = got.frames.slice(i)
  // A one-frame shot can have nothing newly reported: what's on screen is its frame.
  return { ...got, frames: frames.length ? frames : [rest], rest }
}

function checkShot(r: Rate, a: number, b: number, got: { frames: number[]; rest: number; restTime: number; paused: boolean; events: string[]; atPlay: number | null }, wrong: string[], label: string) {
  const before = wrong.length
  const seen = got.frames.filter((f, i) => i === 0 || f !== got.frames[i - 1])
  const outside = seen.filter((f) => f < a || f >= b)
  // Its first frame is reported, or was on screen as it began to play.
  if (seen[0] !== a && got.atPlay !== a) wrong.push(`${label}: first frame presented ${seen[0]}, on screen as it began ${got.atPlay}, want ${a}`)
  if (outside.length) wrong.push(`${label}: showed frames outside [${a}, ${b - 1}]: ${outside.join(',')}`)
  if (got.rest !== b - 1) wrong.push(`${label}: rests on ${got.rest}, want ${b - 1}`)
  if (Math.floor((got.restTime * r.num) / r.den + 1e-6) !== b - 1) wrong.push(`${label}: rests at time ${got.restTime.toFixed(4)}, not in frame ${b - 1}`)
  if (!got.paused) wrong.push(`${label}: still playing`)
  const line = `${label}: ${seen.slice(0, 4).join(',')}${seen.length > 8 ? ' … ' : ','}${seen.slice(-3).join(',')} rest ${got.rest}`
  // When it's wrong, everything: each frame presented and the element's events.
  return wrong.length > before ? `${line}\n      frames ${got.frames.join(',')}\n      events ${got.events.join(' | ')}` : line
}

if (process.env.SHOT_AUDIO === '1') {
  test('audible Cut List, Opticals and Related sections keep combined WebKit audio', async ({ page, browserName }) => {
    const r = rate('23976')
    await page.addInitScript(() => {
      const remove = SourceBuffer.prototype.remove
      SourceBuffer.prototype.remove = function (start, end) {
        if (start > 0 && end > start) document.documentElement.dataset.trimmed = 'yes'
        return remove.call(this, start, end)
      }
    })
    await open(page, r, { start: 10 })
    await ready(page)
    await page.locator('[data-testid="video-0"]').evaluate((el) => {
      const video = el as HTMLVideoElement
      video.muted = false
      video.volume = 0.2
    })
    const wrong: string[] = []
    for (const [a, length] of [[45, 7], [61, 71], [45, 7]]) {
      const got = await playShot(page, r, a, a + length, { clicks: true })
      console.log(checkShot(r, a, a + length, got, wrong, length + ' frames'), got.events)
      if (browserName === 'webkit') {
        const pause = got.events.find(e => e.includes(' pause '))
        expect(Number(pause?.split(' ')[2])).toBeGreaterThanOrEqual((a + length) * r.den / r.num - 0.001)
      }
    }
    if (browserName === 'webkit') expect(await page.locator('html').getAttribute('data-trimmed')).toBeNull()
    expect(wrong).toEqual([])
  })
}

for (const key of ['24', '23976', '25', '5994']) {
  test(`${key}: a double-clicked shot plays from its first frame to its last, and no further`, async ({ page, browserName }) => {
    const r = rate(key)
    const S = r.seg
    await open(page, r, { start: 3 * S + 7 })
    await ready(page)
    const rows: string[] = []
    const wrong: string[] = []
    // Shots: one across a segment boundary, one starting on a boundary (the
    // previous shot's last frame is the previous segment's), one starting
    // just after one, and a one-frame shot.
    const shots: [number, number][] = [[S - 10, S + 12], [2 * S, 2 * S + 15], [S + 1, S + 9], [4 * S + 3, 4 * S + 4]]
    for (const [a, b] of shots) {
      rows.push(checkShot(r, a, b, await playShot(page, r, a, b, { clicks: true }), wrong, `paused, ${a}-${b - 1}`))
    }
    // While playing: double-click another shot.
    await pb(page, 0, 'play')
    await page.waitForTimeout(300)
    rows.push(checkShot(r, 3 * S, 3 * S + 10, await playShot(page, r, 3 * S, 3 * S + 10, { clicks: true }), wrong, `playing, ${3 * S}-${3 * S + 9}`))
    log(browserName, `section ${key}`, rows)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}

test('24: switching shots rapidly: the last one plays, alone', async ({ page, browserName }) => {
  const r = rate('24')
  const S = r.seg
  await open(page, r, { start: 10 })
  await ready(page)
  // Three double-clicks in quick succession; only the last shot plays.
  await page.evaluate(({ S }) => {
    const api = (window as unknown as { __pb: { section: (a: number, b: number, fps: number) => void }[] }).__pb[0]
    api.section(S / 24, (S + 20) / 24, 24)
    api.section((3 * S) / 24, (3 * S + 20) / 24, 24)
  }, { S })
  const rows: string[] = []
  const wrong: string[] = []
  rows.push(checkShot(r, 2 * S, 2 * S + 12, await playShot(page, r, 2 * S, 2 * S + 12, { clicks: true }), wrong, `last of three, ${2 * S}-${2 * S + 11}`))
  log(browserName, 'section switching 24', rows)
  expect(wrong, rows.join('\n')).toEqual([])
})

/**
 * How far before a shot's last frame playback ended, and how far it may have.
 * Three frames always. More only on a machine dropping frames as the shot
 * ends: the player then stops a skip early, so that the next one can't show
 * the following shot. So the most it skipped in one go in the last half
 * second it played, read off the frames it presented, and never more than
 * 200 ms (4 frames at 24, 11 at 59.94), less than the 250 ms stall made early
 * in the shot, which is outside that half second and must be forgotten.
 */
function endOfPlay(r: Rate, b: number, frames: number[]) {
  const fps = r.num / r.den
  const played = frames.filter((f, i) => f < b - 1 && (i === 0 || f !== frames[i - 1]))
  const before = Math.max(...played)
  const tail = played.filter((f) => f >= before - Math.round(fps / 2))
  const skipped = Math.max(0, ...tail.slice(1).map((f, i) => f - tail[i]))
  const cap = Math.floor(0.2 * fps)
  return { before, short: b - 1 - before, skipped, cap, allowed: Math.max(3, Math.min(skipped, cap)) }
}

for (const key of ['24', '5994']) {
  test(`${key}: a hiccup early in a long shot doesn't cut its end short`, async ({ page, browserName }) => {
    const r = rate(key)
    const S = r.seg
    await open(page, r, { start: 10 })
    await ready(page)
    const rows: string[] = []
    const wrong: string[] = []
    const a = S
    const b = 4 * S // three segments: 6 s
    const got = await playShot(page, r, a, b, { clicks: true, hiccupAt: 400 })
    rows.push(checkShot(r, a, b, got, wrong, `hiccup, ${a}-${b - 1}`))
    // Played on to the end: the frames just before the last were presented
    // by playback, not skipped by an early stop.
    const e = endOfPlay(r, b, got.frames)
    rows.push(`end: played to ${e.before}, ${e.short} before the last; the machine skipped up to ${e.skipped} near the end, allowed ${e.allowed} (cap ${e.cap})${e.short > 3 ? ' ALLOWANCE USED' : ''}`)
    if (e.short > e.allowed) wrong.push(`stopped early: playback ended at ${e.before}, the shot at ${b - 1}, allowed ${e.allowed} (frames ${got.frames.slice(-8).join(',')})`)
    log(browserName, `hiccup ${key}`, rows)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}

for (const key of ['24', '5994']) {
  test(`${key}: held up as the shot ends, it still stops on its last frame and shows nothing of the next`, async ({ page, browserName }) => {
    const r = rate(key)
    const S = r.seg
    const fps = r.num / r.den
    await open(page, r, { start: 10 })
    await ready(page)
    const rows: string[] = []
    const wrong: string[] = []
    // The page stands still for 250 ms right across the shot's end, with no
    // sign of it before. A short shot, and one across a segment boundary.
    for (const [a, b] of [[S + 3, S + 3 + Math.round(fps / 3)], [2 * S - 6, 2 * S + Math.round(fps)]]) {
      const got = await playShot(page, r, a, b, { clicks: true, hiccupAt: ((b - a) / fps) * 1000 - 100 })
      rows.push(checkShot(r, a, b, got, wrong, `held up at its end, ${a}-${b - 1}`))
    }
    log(browserName, `held up ${key}`, rows)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}

type End = { last: number; furthest: number; ok: boolean; pausedIn: number; hold: number; far: number; first: number }
/** Track the media clock separately from the numbered video frames. */
const clockShot = (page: Page, r: Rate, a: number, b: number, load: string) =>
  page.evaluate(({ a, b, num, den, load }) => new Promise<End>((resolve) => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
    const api = (window as unknown as { __pb: { seek: (t: number) => void; section: (a: number, b: number, fps: number) => void }[] }).__pb[0]
    const canvas = document.createElement('canvas')
    canvas.width = 384
    canvas.height = 64
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    const read = () => {
      if (v.readyState < 2) return -1
      ctx.drawImage(v, 0, 0, 384, 64)
      const px = ctx.getImageData(0, 24, 384, 1).data
      let n = 0
      for (let bit = 0; bit < 12; bit++) if (px[(bit * 32 + 16) * 4] > 128) n |= 1 << bit
      return n
    }
    let furthest = -1
    let animation = 0
    const watch = () => {
      if (playedAt) furthest = Math.max(furthest, read())
      animation = requestAnimationFrame(watch)
    }
    animation = requestAnimationFrame(watch)
    const own = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!.get!
    const at = () => (own.call(v) * num) / den - (b - 1)
    const fps = num / den
    let far = -99, pausedAt = 0, pausedIn = 0, playedAt = 0
    const t0 = performance.now()
    const busy = (ms: number) => { const to = performance.now() + ms; while (performance.now() < to) { /* held up */ } }
    const every = load === 'busy' ? setInterval(() => busy(45), 250) : 0
    const poll = setInterval(() => { if (playedAt && !v.paused) far = Math.max(far, at()) }, 3)
    // As Safari's engine can on a stream handed from one tool to another: once
    // it plays, every frame reported at 0.
    type Raw = (cb: (now: number, m: object) => void) => number
    const proto = HTMLVideoElement.prototype as unknown as { requestVideoFrameCallback: Raw }
    const real = proto.requestVideoFrameCallback
    if (load === 'misreported') proto.requestVideoFrameCallback = function (this: HTMLVideoElement, cb) { return real.call(this, (now, m) => cb(now, playedAt ? { ...m, mediaTime: 0 } : m)) }
    const onPlay = () => { playedAt = performance.now(); if (load === 'frozen') setTimeout(() => busy(300), Math.max(0, ((b - a) / fps) * 1000 - 120)) }
    const onPause = () => { if (playedAt) { pausedAt = performance.now(); pausedIn = at(); far = Math.max(far, pausedIn) } }
    v.addEventListener('play', onPlay); v.addEventListener('pause', onPause)
    api.seek((a + 0.5) / fps); api.section(a / fps, b / fps, fps)
    let seekedAt = 0
    const onSeeked = () => { if (pausedAt) seekedAt = performance.now() }
    v.addEventListener('seeked', onSeeked)
    const done = () => {
      if ((pausedAt && performance.now() - pausedAt > 700) || performance.now() - t0 > 9000) {
        cancelAnimationFrame(animation)
        clearInterval(every); clearInterval(poll)
        proto.requestVideoFrameCallback = real
        for (const [k, f] of [['play', onPlay], ['pause', onPause], ['seeked', onSeeked]] as const) v.removeEventListener(k, f)
        const rest = (v.currentTime * num) / den
        return resolve({ last: read(), furthest, ok: v.paused && Math.floor(rest + 1e-4) === b - 1, pausedIn, hold: pausedIn < 0 ? seekedAt - pausedAt : 0, far, first: playedAt - t0 })
      }
      setTimeout(done, 20)
    }
    done()
  }), { a, b, num: r.num, den: r.den, load })

// The page as it is, redrawing a lot, standing still right as the shot ends,
// and frames reported at the wrong time.
for (const key of ['23976', '24', '25', '2997', '5994']) {
  test(`${key}: a double-clicked shot plays into its last frame: it never stops on the one before, nor runs on`, async ({ page, browserName }) => {
    test.setTimeout(120_000)
    const r = rate(key)
    const S = r.seg
    await open(page, r, { start: 10 })
    await ready(page)
    const wrong: string[] = []
    const audio = process.env.SHOT_AUDIO === '1'
    if (audio) {
      const master = await page.request.get(`/harness/ladder/r${key}/master.m3u8`)
      expect(await master.text()).toContain('mp4a')
    }
    const limit = audio ? 1 + 1024 / 48000 * r.num / r.den : 1.02
    for (const load of ['quiet', 'busy', 'frozen', 'misreported'])
      for (const [i, n] of [5, 10, 24, 48].entries()) {
        const a = S * (1 + (i % 3)) + 7 * i - 5
        const g = await clockShot(page, r, a, a + n, load)
        const what = `${load}, ${a}-${a + n - 1}`
        if (g.pausedIn < 0) wrong.push(`${what}: stopped ${(-g.pausedIn).toFixed(2)} frames before its last, for ${Math.round(g.hold)} ms`)
        if (g.last !== a + n - 1 || g.furthest >= a + n) wrong.push(`${what}: last picture ${g.last}, furthest ${g.furthest}`)
        if (g.far >= limit) wrong.push(`${what}: played ${(g.far - 1).toFixed(2)} frames into the next shot`)
        if (!g.ok) wrong.push(`${what}: not left on its last frame`)
      }
    log(browserName, `into its last frame ${key}`, wrong)
    expect(wrong).toEqual([])
  })
}

test('24: a shot interrupted: sought away from, paused and played on past its end, another begun', async ({ page, browserName }) => {
  test.setTimeout(120_000)
  const r = rate('24')
  const S = r.seg
  await open(page, r, { start: 10 })
  await ready(page)
  const section = (a: number, b: number) => page.evaluate(([x, y]) => (window as unknown as { __pb: { section: (a: number, b: number, fps: number) => void }[] }).__pb[0].section(x / 24, y / 24, 24), [a, b])
  const video = (fn: string, t = 0) => page.evaluate(([f, x]) => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
    if (f === 'seek') v.currentTime = x as number
    else if (f === 'play') void v.play()
    else v.pause()
  }, [fn, t] as const)
  const state = () => page.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
    return { frame: Math.floor(v.currentTime * 24 + 1e-3), length: Math.round(v.duration), paused: v.paused, left: Object.getOwnPropertyNames(v).filter((n) => n === 'duration' || n === 'seeking') }
  })
  const length = (await state()).length
  const rest = async (what: string, want: number) => {
    await expect.poll(async () => (await state()).paused, { timeout: 15_000 }).toBe(true)
    await page.waitForTimeout(500)
    expect({ what, ...(await state()), picture: await onScreen(page) }).toEqual({ what, frame: want, length, paused: true, left: [], picture: want })
  }
  await section(S + 3, S + 27)
  await page.waitForTimeout(1500)
  await rest('played out', S + 26)
  // On past where the stream was cut off.
  await video('play')
  await expect.poll(async () => (await state()).frame, { timeout: 15_000 }).toBeGreaterThan(S + 40)
  await video('pause')
  // Sought away from in the middle: far ahead, and back.
  for (const to of [4 * S + 5, 12]) {
    await section(S + 3, S + 63)
    await page.waitForTimeout(1200)
    await video('seek', (to + 0.5) / 24)
    expect((await state()).frame).toBeGreaterThanOrEqual(to)
    await video('pause')
    await video('seek', (to + 0.5) / 24)
    await rest(`sought to ${to}`, to)
  }
  // Paused by hand, then played on past the shot's end.
  await section(S + 3, S + 40)
  await page.waitForTimeout(900)
  await video('pause')
  await page.waitForTimeout(100)
  await video('play')
  await expect.poll(async () => (await state()).frame, { timeout: 15_000 }).toBeGreaterThan(S + 50)
  await video('pause')
  // Another begun in the middle, twice over: the last one plays out, alone.
  await section(S + 3, S + 63)
  await page.waitForTimeout(700)
  await section(3 * S, 3 * S + 20)
  await page.waitForTimeout(80)
  await section(2 * S + 5, 2 * S + 17)
  await page.waitForTimeout(1500)
  await rest('the last of three', 2 * S + 16)
  log(browserName, 'interrupted', ['ok'])
})

/**
 * A quick look, as opened: every frame seen from the moment it's uncovered
 * (the picture read at each refresh of the display, not only the frames the
 * browser says it presented) until it has stopped.
 */
async function quickLook(page: Page, r: Rate, a: number, z: number) {
  // Sound off, so playing isn't refused for want of a click.
  await page.addInitScript(() => window.localStorage.setItem('ff:vfx-preview-muted', '1'))
  if (ENGINE === 'previous') await page.addInitScript(() => window.localStorage.setItem('ff-playback-engine', 'previous'))
  await page.goto(`/harness/playback?rate=${r.key}&look=${a}-${z}`)
  const seen = await page.evaluate(
    ({ playMs }) =>
      new Promise<number[]>((resolve) => {
        const c = document.createElement('canvas')
        c.width = 384
        c.height = 64
        const g = c.getContext('2d', { willReadFrequently: true })!
        const seen: number[] = []
        const t0 = performance.now()
        let since = 0
        const tick = () => {
          const v = document.querySelector<HTMLVideoElement>('[role="dialog"] video')
          const cover = v?.nextElementSibling as HTMLElement | null
          // Covered again once it has begun: a blink of black, -1.
          if (since && Number(cover?.style.opacity || 0) >= 0.5 && seen[seen.length - 1] !== -1) seen.push(-1)
          if (v && v.readyState >= 2 && Number(cover?.style.opacity || 0) < 0.5) {
            g.drawImage(v, 0, 0, 384, 64)
            const px = g.getImageData(0, 24, 384, 1).data
            let n = 0
            for (let b = 0; b < 12; b++) if (px[Math.floor((b + 0.5) * 32) * 4] > 128) n |= 1 << b
            if (seen[seen.length - 1] !== n) seen.push(n)
            // The very first refreshes can come before there's a cover at all.
            if (n === 0 && seen.length === 1) seen.length = 0
            else if (!since) since = performance.now()
          }
          if ((since && performance.now() - since > playMs + 1200) || performance.now() - t0 > 20_000) resolve(seen)
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
    { playMs: ((z + 1 - a) * r.den * 1000) / r.num },
  )
  return seen
}

for (const key of ['24', '23976', '25', '5994']) {
  test(`${key}: a quick look shows its first frame and its last, and nothing of the shots either side`, async ({ page, browserName }) => {
    const r = rate(key)
    const S = r.seg
    const rows: string[] = []
    const wrong: string[] = []
    for (const [a, z] of [[S, S + 11], [2 * S - 1, 2 * S + 5], [S + 7, S + 8], [3 * S - 4, 3 * S - 1], [S + 20, S + 20]]) {
      const seen = await quickLook(page, r, a, z)
      // Where it rests is read off the screen: a canvas in Safari can be a
      // frame or more behind it once paused.
      const rest = await onScreen(page, 0, '[role="dialog"] video')
      const row = `${a}-${z}: ${seen.join(',')} rest ${rest}`
      rows.push(row)
      if (seen[0] !== a || rest !== z || seen.some((f) => f < a || f > z)) wrong.push(row)
    }
    log(browserName, `quick look ${key}`, rows)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}

// Safari's own player (the quick look's, and Music, ADR and Continuity's): played,
// paused and sought, it kept the picture it was paused on while the timecode
// moved, until the next seek. A fresh player for each, as it's the first that goes.
for (const key of ['23976', '2997', '5994']) {
  test(`${key}: Safari's own player: the first jump after playing is drawn`, async ({ browser, browserName }) => {
    test.skip(browserName !== 'webkit', "Safari's engine only")
    const r = rate(key)
    const wrong: string[] = []
    for (const [want, gap] of [[r.seg + 9, 0], [2 * r.seg - 1, 300], [2 * r.seg, 0], [7, 300], [-1, 300], [3 * r.seg + 4, 16]]) {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      await open(page, r, { steady: true })
      await ready(page)
      const to = await page.evaluate(async ([want, gap, num, den]) => {
        const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
        v.muted = true
        await v.play()
        await new Promise((done) => setTimeout(done, 450))
        v.pause()
        if (gap) await new Promise((done) => setTimeout(done, gap))
        // -1: a step on from where it stands.
        const f = want < 0 ? Math.floor((v.currentTime * num) / den + 1e-3) + 1 : want
        v.currentTime = ((f + 0.5) * den) / num
        await new Promise((done) => setTimeout(done, 900))
        return f
      }, [want, gap, r.num, r.den])
      const shows = await onScreen(page, 0)
      if (shows !== to) wrong.push(`paused ${gap} ms, then to ${to}: shows ${shows}`)
      await ctx.close()
    }
    log(browserName, `first jump after playing ${key}`, wrong)
    expect(wrong).toEqual([])
  })
}
