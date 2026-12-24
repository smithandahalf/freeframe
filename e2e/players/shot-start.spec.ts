import { expect, test, type Page } from '@playwright/test'

/**
 * A shot that starts on the last frame or two of a segment not loaded yet,
 * with the next one there (fork): opened partway in, then back over each
 * boundary. The engine takes the next segment's first frame for it, so that
 * flashed until the right one came (lib/hold-seek). What's on screen is read
 * from the picture at every refresh: each frame shows its own number.
 */
test.describe.configure({ timeout: 90_000 })

const RATES = [
  { key: '24', num: 24, den: 1, seg: 48 },
  { key: '23976', num: 24000, den: 1001, seg: 48 },
  { key: '25', num: 25, den: 1, seg: 50 },
  { key: '5994', num: 60000, den: 1001, seg: 120 },
]
type Rate = (typeof RATES)[number]
const fps = (r: Rate) => r.num / r.den

/** Opened on the fifth segment, and nothing before it loaded. */
async function open(page: Page, r: Rate) {
  const start = 4 * r.seg + 3
  await page.goto(`/harness/playback?rate=${r.key}&start=${start}`)
  await page.waitForFunction(
    ({ t }) => {
      const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')
      return !!v && v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime - t) < 0.02 && v.buffered.length > 0 && v.buffered.end(v.buffered.length - 1) > v.duration - 0.2
    },
    { t: (start + 0.5) / fps(r) },
  )
  await page.waitForTimeout(300)
}

type Do = { seek?: number[]; section?: [number, number]; play?: boolean }
type Seen = { old: number; pictures: { n: number; at: number }[]; time: number; paused: boolean; before: string; log: string }

/** Does it, and every picture on screen until it has been still for a while. */
async function watch(page: Page, r: Rate, what: Do, ms = 900): Promise<Seen> {
  return page.evaluate(
    ({ what, fps, ms }) =>
      new Promise<Seen>((resolve) => {
        const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
        type Api = { seek: (t: number) => void; play: () => void; section: (a: number, b: number, fps: number) => void }
        const api = (window as unknown as { __pb: Api[] }).__pb[0]
        const c = document.createElement('canvas')
        c.width = 384
        c.height = 64
        const g = c.getContext('2d', { willReadFrequently: true })!
        const read = () => {
          g.drawImage(v, 0, 0, 384, 64)
          const px = g.getImageData(0, 24, 384, 1).data
          let n = 0
          for (let k = 0; k < 12; k++) if (px[Math.floor((k + 0.5) * 32) * 4] > 128) n |= 1 << k
          return n
        }
        const old = read()
        const before = [...Array(v.buffered.length).keys()].map((i) => `${(v.buffered.start(i) * fps).toFixed(1)}-${(v.buffered.end(i) * fps).toFixed(1)}`).join(',')
        const pictures: { n: number; at: number }[] = []
        const t0 = performance.now()
        const log: string[] = []
        const note = (e: Event) => log.push(`${Math.round(performance.now() - t0)} ${e.type} ${(v.currentTime * fps).toFixed(2)}`)
        for (const e of ['seeking', 'seeked', 'play', 'playing', 'pause', 'waiting']) v.addEventListener(e, note)
        let on = true
        const look = () => {
          if (!on) return
          requestAnimationFrame(look)
          const n = read()
          if (n !== (pictures.at(-1)?.n ?? old)) pictures.push({ n, at: Math.round(performance.now() - t0) })
        }
        requestAnimationFrame(look)
        for (const f of what.seek ?? []) api.seek((f + 0.5) / fps)
        if (what.section) api.section(what.section[0] / fps, what.section[1] / fps, fps)
        if (what.play) api.play()
        setTimeout(() => {
          on = false
          resolve({ old, pictures, time: v.currentTime * fps, paused: v.paused, before, log: log.join('; ') })
        }, ms)
      }),
    { what, fps: fps(r), ms },
  )
}

const told = (what: string, s: Seen) => `${what}: from ${s.old} [${s.before}] saw ${s.pictures.map((p) => `${p.n}@${p.at}`).join(' ')}; ${s.log}`

for (const r of RATES) {
  test(`${r.key}: a click back over a boundary shows nothing but its frame`, async ({ page }) => {
    await open(page, r)
    // The last frame of each segment before, then (loaded by then) the one two before the end.
    for (const f of [4 * r.seg - 1, 3 * r.seg - 1, 2 * r.seg - 2, r.seg - 1]) {
      const s = await watch(page, r, { seek: [f] })
      const line = told(`${r.key} click ${f}`, s)
      console.log(line)
      expect(s.pictures.map((p) => p.n), line).toEqual([f])
      expect(Math.floor(s.time + 0.01)).toBe(f)
    }
  })

  test(`${r.key}: a double-click there starts on its first frame and only goes forward`, async ({ page }) => {
    await open(page, r)
    for (const a of [4 * r.seg - 1, 3 * r.seg - 1, 2 * r.seg - 1]) {
      const z = a + 11
      const s = await watch(page, r, { section: [a, z + 1] }, 1800)
      const line = told(`${r.key} double-click ${a}-${z}`, s)
      console.log(line)
      const seen = s.pictures.map((p) => p.n)
      expect(seen[0], line).toBe(a)
      expect(seen.at(-1), line).toBe(z)
      expect(seen.every((n, i) => n >= a && n <= z && (i === 0 || n > seen[i - 1])), line).toBe(true)
      expect(s.paused).toBe(true)
    }
  })
}

const R = RATES[0]
test('quick clicks: only the last one is shown', async ({ page }) => {
  await open(page, R)
  // Three places, each waiting for its segment, at once.
  let s = await watch(page, R, { seek: [191, 143, 95] })
  expect(s.pictures.map((p) => p.n), told('three waiting', s)).toEqual([95])
  // One waiting, then one that's loaded.
  await open(page, R)
  s = await watch(page, R, { seek: [191, 200] })
  expect(s.pictures.map((p) => p.n), told('waiting, then loaded', s)).toEqual([200])
  expect(Math.floor(s.time)).toBe(200)
  // A click, then a double-click on another shot, before the first is in.
  await open(page, R)
  s = await watch(page, R, { seek: [191], section: [143, 150] }, 1500)
  const seen = s.pictures.map((p) => p.n)
  expect(seen[0], told('click, then double-click', s)).toBe(143)
  expect(seen.at(-1)).toBe(149)
  expect(seen).not.toContain(191)
})

test('play straight after a click there starts on its frame', async ({ page }) => {
  await open(page, R)
  const s = await watch(page, R, { seek: [191], play: true }, 900)
  const line = told('click and play 191', s)
  console.log(line)
  const seen = s.pictures.map((p) => p.n)
  // Its frame, or the one after: a seek lands in a frame's middle, and Chrome
  // can be past the half that's left before the first refresh. Never earlier.
  expect([191, 192], line).toContain(seen[0])
  expect(s.paused).toBe(false)
  expect(seen.every((n, i) => i === 0 || n > seen[i - 1]), line).toBe(true)
})

test('how long it takes, next to a seek the engine waits for by itself', async ({ page }) => {
  const ms: { edge: number[]; middle: number[] } = { edge: [], middle: [] }
  for (let i = 0; i < 5; i++) {
    await open(page, R)
    ms.edge.push((await watch(page, R, { seek: [191] })).pictures.at(-1)?.at ?? -1)
    await open(page, R)
    ms.middle.push((await watch(page, R, { seek: [165] })).pictures.at(-1)?.at ?? -1)
  }
  console.log(`latency: held seek ${ms.edge.join(' ')} ms; a seek into the middle of the same segment ${ms.middle.join(' ')} ms`)
  expect(Math.min(...ms.edge)).toBeGreaterThan(0)
})

// A film's sound starts a little after its picture in each segment, and
// Safari's engine counts what's before it as not playable: a loaded segment's
// first frame looked missing, and a seek there waited for nothing.
const S: Rate = { key: '24s', num: 24, den: 1, seg: 48 }
test('with sound: either side of a boundary, no seek is left waiting', async ({ page }) => {
  await open(page, S)
  const rows = await page.evaluate(async () => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
    const api = (window as unknown as { __pb: { seek: (t: number) => void }[] }).__pb[0]
    const out: { t: number; ms: number; starts: string }[] = []
    // Just after each boundary (its segment is in), then just before (not in yet).
    for (const at of [8, 6, 4, 2]) {
      for (const ms of [22, 12, 2, -2, -12, -20.8]) {
        const t = at + ms / 1000
        const starts = [...Array(v.buffered.length).keys()].map((i) => (v.buffered.start(i) * 1000).toFixed(0)).join(',')
        const t0 = performance.now()
        api.seek(t)
        while ((v.seeking || Math.abs(v.currentTime - t) > 0.003) && performance.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 5))
        out.push({ t: Math.round(t * 1000), ms: Math.round(performance.now() - t0), starts })
      }
    }
    return out
  })
  const line = rows.map((r) => `${r.t}: ${r.ms} ms (loaded from ${r.starts})`).join('\n')
  console.log(`BOUNDARY\n${line}`)
  expect(rows.filter((r) => r.ms > 1500), line).toEqual([])
})

test('with sound: played backwards over the boundaries', async ({ page }) => {
  await open(page, S)
  const got = await page.evaluate(
    () =>
      new Promise<{ time: number; longest: number; where: number }>((resolve) => {
        const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
        const api = (window as unknown as { __pb: { seek: (t: number) => void }[] }).__pb[0]
        const t0 = performance.now()
        let was = t0
        let longest = 0
        let where = 0
        const step = () => {
          const now = performance.now()
          if (now - t0 > 9000 || v.currentTime < 2.5) return resolve({ time: v.currentTime, longest: Math.round(longest), where })
          if (!v.seeking) {
            if (now - was > longest) [longest, where] = [now - was, v.currentTime]
            api.seek(v.currentTime - Math.min(0.5, (now - was) / 1000))
            was = now
          }
          requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }),
  )
  console.log(`BACKWARDS to ${got.time.toFixed(2)} s; longest wait ${got.longest} ms at ${got.where.toFixed(3)}`)
  expect(got.time).toBeLessThan(2.5)
  expect(got.longest).toBeLessThan(1500)
})
