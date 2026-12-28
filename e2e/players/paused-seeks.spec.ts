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


const drawn = (page: Page) => page.evaluate(() => {
  const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
  const c = document.createElement('canvas')
  c.width = 384; c.height = 64
  const g = c.getContext('2d')!
  g.drawImage(v, 0, 0, 384, 64)
  const px = g.getImageData(0, 24, 384, 1).data
  let n = 0
  for (let b = 0; b < 12; b++) if (px[(b * 32 + 16) * 4] > 128) n |= 1 << b
  return n
})

// Codex's recipe: a fresh page, and one paused seek soon after its first
// picture, into what isn't loaded yet; the element's own picture, and the screen.
for (const steady of [false, true])
  for (const [key, to] of [['23976', 60], ['2997', 75], ['5994', 151]] as const)
    test(`fresh, ${steady ? 'own player' : 'hls.js'} ${key}`, async ({ browser, browserName }) => {
      test.setTimeout(600_000)
      const r = rate(key)
      let stuck = 0, n = 0
      for (const [start, wait] of [[undefined, 450], [10, 450], [undefined, 0], [10, 100]] as const)
        for (let k = 0; k < 7; k++) {
          const ctx = await browser.newContext()
          const page = await ctx.newPage()
          const { engine } = await open(page, r, { start, steady })
          await page.waitForTimeout(wait)
          const events = await page.evaluate(async (t) => {
            const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
            const t0 = performance.now(), log: string[] = []
            const has = () => { const b = v.buffered; const x: string[] = []; for (let i = 0; i < b.length; i++) x.push(`${b.start(i).toFixed(2)}-${b.end(i).toFixed(2)}`); return x.join(',') }
            const say = (e: Event) => log.push(`${Math.round(performance.now() - t0)} ${e.type}@${v.currentTime.toFixed(4)}[${has()}]`)
            for (const e of ['seeking', 'seeked', 'progress']) v.addEventListener(e, say)
            const cb = (_n: number, m: { mediaTime: number }) => { log.push(`${Math.round(performance.now() - t0)} drew ${m.mediaTime.toFixed(4)}`); w.requestVideoFrameCallback(cb) }
            const w = v as unknown as { requestVideoFrameCallback: (f: typeof cb) => number }
            w.requestVideoFrameCallback(cb)
            log.push(`at ${v.currentTime.toFixed(4)}[${has()}]`)
            v.currentTime = t
            await new Promise((r) => setTimeout(r, 500))
            return log.join(' ')
          }, mid(r, to))
          n++
          const el = await drawn(page), screen = await onScreen(page)
          if (el !== to || screen !== to) {
            stuck++
            await page.waitForTimeout(750)
            const el2 = await drawn(page), screen2 = await onScreen(page)
            // What brings it up?
            const tries: string[] = []
            const v = (code: string) => page.evaluate((c) => { const x = document.querySelector('[data-testid="video-0"]'); return new Function('v', c)(x) }, code)
            for (const [name, code] of [
              ['repaint', "v.style.opacity='0.99'"], ['1.5 ms on', 'v.currentTime += 0.0015'], ['1.5 ms back', 'v.currentTime -= 0.0015'], ['4 ms on', 'v.currentTime += 0.004'],
              ['12 ms on', 'v.currentTime += 0.012'], ['a frame on and back', 'const t=v.currentTime; v.currentTime=t+0.05; return new Promise(r=>v.addEventListener("seeked",()=>{v.currentTime=t;setTimeout(r,200)},{once:true}))'],
              ['played a moment', 'v.muted=true; return v.play().then(()=>new Promise(r=>setTimeout(()=>{v.pause();r()},60)))'],
            ] as const) {
              await v(code)
              await page.waitForTimeout(300)
              const [e, s] = [await drawn(page), await onScreen(page)]
              tries.push(`${name}: ${e}/${s}`)
              if (e >= to - 1 && e <= to + 6 && s === e) break
            }
            console.log(`STALE ${process.env.CODE} ${browserName} ${engine} ${key} opened ${start ?? 0} +${wait} ms, want ${to}: element ${el}, screen ${screen}; 0.75 s on ${el2}/${screen2} | ${tries.join('; ')} | ${events} | ${await guardLog(page)}`)
          }
          await ctx.close()
        }
      console.log(`SEEKS ${process.env.CODE} ${browserName} fresh ${steady ? 'own' : 'hls.js'} ${key}: ${stuck} of ${n} wrong`)
    })

for (const steady of [false, true])
  for (const key of ['23976', '24', '25', '2997', '5994'])
    test(`${steady ? 'own player' : 'hls.js'} ${key}: paused seeks, what is on screen`, async ({ page, browserName }) => {
      test.setTimeout(400_000)
      const r = rate(key)
      const S = r.seg
      const { engine } = await open(page, r, { start: 10, steady })
      await page.waitForTimeout(1500)
      let seed = 7
      const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
      let at = 10, wrong = 0
      const by: Record<string, [number, number]> = {}
      for (let i = 0; i < 56; i++) {
        const kind = ['step', 'back', 'near', 'far', 'edge', 'after play', 'three quick'][i % 7]
        const want = Math.max(1, Math.min(r.frames - 3, kind === 'step' ? at + 1 : kind === 'back' ? at - 1 : kind === 'near' ? at + 5 + rnd(9) : kind === 'edge' ? S * (1 + rnd(4)) - rnd(2) : rnd(r.frames - 4)))
        const events = await page.evaluate(async ([t, how, fps]) => {
          const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
          const api = (window as unknown as { __pb: { seek: (t: number) => void }[] }).__pb[0]
          const log: string[] = []
          const t0 = performance.now()
          const say = (e: Event) => log.push(`${Math.round(performance.now() - t0)} ${e.type}`)
          for (const k of ['seeking', 'seeked']) v.addEventListener(k, say)
          let reported = -1
          const cb = (_n: number, m: { mediaTime: number }) => { reported = Math.floor(m.mediaTime * (fps as number) + 0.25); log.push(`${Math.round(performance.now() - t0)} drew ${reported}`) }
          if (how === 'after play') { v.muted = true; await v.play().catch(() => {}); await new Promise((r) => setTimeout(r, 250)); v.pause() }
          if (how === 'three quick') { api.seek((t as number) * 0.5); await new Promise((r) => setTimeout(r, 8)); api.seek((t as number) * 0.8); await new Promise((r) => setTimeout(r, 12)) }
          ;(v as unknown as { requestVideoFrameCallback: (f: typeof cb) => number }).requestVideoFrameCallback(cb)
          api.seek(t as number)
          await new Promise<void>((done) => { const from = performance.now(); const look = () => (!v.seeking && performance.now() - from > 30) || performance.now() - from > 6000 ? done() : void setTimeout(look, 5); look() })
          await new Promise((r) => setTimeout(r, 150))
          for (const k of ['seeking', 'seeked']) v.removeEventListener(k, say)
          return log.join(' ')
        }, [mid(r, want), kind, r.num / r.den] as const)
        const got = await onScreen(page)
        by[kind] ??= [0, 0]
        by[kind][1]++
        if (got !== want) {
          by[kind][0]++
          wrong++
          const el = await drawn(page)
          const again = await onScreen(page)
          await page.waitForTimeout(700)
          const later = await onScreen(page)
          const time = await page.evaluate(() => document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!.currentTime)
          await page.evaluate(() => { const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!; v.style.opacity = '0.999' })
          await page.waitForTimeout(80)
          const painted = await onScreen(page)
          await page.evaluate(() => { const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!; v.style.opacity = ''; v.currentTime += 0.0002 })
          await page.waitForTimeout(250)
          const nudged = await onScreen(page)
          console.log(`STALE ${process.env.CODE} ${browserName} ${engine} ${key} #${i} ${kind} ${at}>${want}: screen ${got}, clock ${Math.floor((time * r.num) / r.den + 1e-3)}, the video itself ${el}, again ${again}, 0.7 s on ${later}, repainted ${painted}, sought again ${nudged} | ${events} | ${await guardLog(page)}`)
        }
        at = want
      }
      console.log(`SEEKS ${process.env.CODE} ${browserName} ${engine} ${key}: ${wrong} of 56 behind; ${Object.entries(by).map(([k, [a, b]]) => `${k} ${a}/${b}`).join(', ')}`)
    })
