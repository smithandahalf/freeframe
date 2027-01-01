import { createServer, request, type Server } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'

/**
 * The quick look's end and its replays (fork), as they look: not only which
 * frames come up, but how long each stays, and at what size the picture is
 * decoded. Read off the picture at every refresh of the display.
 *
 * In Safari on a Mac the quick look plays in Safari's own player, which loads
 * outside the page; so everything comes through a small server here that
 * counts what's asked for (the page too: a picture from another address can't
 * be read back).
 */

type Sample = { n: number; h: number; at: number }
type Note = { how: string; asked: number; took: number | null; gap: number }

const RATES = {
  '24': { num: 24, den: 1, seg: 48 },
  '23976': { num: 24000, den: 1001, seg: 48 },
  '5994': { num: 60000, den: 1001, seg: 120 },
} as const
type Key = keyof typeof RATES

let server: Server
let port = 0
let asked: string[] = []

test.beforeAll(async ({}, info) => {
  const app = new URL(info.project.use.baseURL ?? 'http://localhost:3000')
  const root = path.join(__dirname, 'fixtures')
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/harness/ladder/')) {
      const on = request({ host: app.hostname, port: app.port || 80, path: req.url, method: req.method, headers: { ...req.headers, host: app.host } }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers)
        r.pipe(res)
      })
      on.on('error', () => res.writeHead(502).end())
      return void req.pipe(on)
    }
    const name = url.pathname.replace(/^\/harness\//, '')
    try {
      const body = await readFile(process.env.SHOT_B_FRAME_LADDER
        ? path.join(process.env.SHOT_B_FRAME_LADDER, name.slice('ladder/'.length))
        : path.join(root, name))
      asked.push(name.replace(/^ladder\/r\d+\//, ''))
      res.setHeader('Content-Type', name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4')
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
      if (range) {
        const from = Number(range[1])
        const to = Math.min(body.length - 1, range[2] ? Number(range[2]) : body.length - 1)
        res.writeHead(206, { 'Content-Range': `bytes ${from}-${to}/${body.length}`, 'Accept-Ranges': 'bytes' })
        return void res.end(body.subarray(from, to + 1))
      }
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise<void>((r) => server.listen(0, () => r()))
  port = (server.address() as { port: number }).port
})
test.afterAll(() => {
  server.close()
})

/** Watches from now until the picture has been still for `rest` ms. */
async function watch(page: Page, rest: number, cap = 20_000): Promise<{ seen: Sample[]; worst: number; engine: string }> {
  return page.evaluate(
    ({ rest, cap }) =>
      new Promise<{ seen: Sample[]; worst: number; engine: string }>((resolve) => {
        const c = document.createElement('canvas')
        c.width = 384
        c.height = 64
        const g = c.getContext('2d', { willReadFrequently: true })!
        const seen: Sample[] = []
        const t0 = performance.now()
        let was = 0
        let worst = 0
        const tick = () => {
          const now = performance.now()
          const v = document.querySelector<HTMLVideoElement>('[role="dialog"] video')
          const tail = v?.nextElementSibling as HTMLElement | null
          const held = tail instanceof HTMLCanvasElement && tail.hasAttribute('data-shot-tail') ? tail : null
          const cover = (held ? held.nextElementSibling : tail) as HTMLElement | null
          let n = -1
          if (v && v.readyState >= 2 && Number(cover?.style.opacity || 0) < 0.5) {
            g.drawImage(held ?? v, 0, 0, 384, 64)
            const px = g.getImageData(0, 24, 384, 1).data
            n = 0
            for (let b = 0; b < 12; b++) if (px[Math.floor((b + 0.5) * 32) * 4] > 128) n |= 1 << b
          }
          const last = seen[seen.length - 1]
          if (!last || last.n !== n || last.h !== (v?.videoHeight ?? 0)) seen.push({ n, h: v?.videoHeight ?? 0, at: now })
          if (was && seen.some((s) => s.n > 0) && !v?.paused) worst = Math.max(worst, now - was)
          was = now
          const begun = seen.some((s) => s.n > 0)
          if ((begun && v?.paused && now - seen[seen.length - 1].at > rest) || now - t0 > cap) resolve({ seen, worst, engine: v?.dataset.engine ?? '?' })
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
    { rest, cap },
  )
}

async function open(page: Page, key: Key, a: number, z: number, store: Record<string, string> = {}) {
  await page.addInitScript((s) => {
    for (const [k, v] of Object.entries({ 'ff:vfx-preview-muted': '1', ...s })) localStorage.setItem(k, v)
  }, store)
  asked = []
  await page.goto(`http://localhost:${port}${process.env.WORKSPACE_PREFIX ?? ''}/harness/playback?rate=${key}&look=${a}-${z}`)
}

const replay = async (page: Page) => {
  await page.keyboard.press(' ')
}

/** How long each of the last five frames before the shot's last stayed up (ms), the last of them first to last. */
function holds(seen: Sample[], z: number): { frame: number; ms: number }[] {
  const frames = seen.filter((s, i) => i === 0 || s.n !== seen[i - 1].n)
  const out: { frame: number; ms: number }[] = []
  frames.forEach((s, i) => {
    if (s.n >= z - 5 && s.n < z && frames[i + 1]) out.push({ frame: s.n - z, ms: Math.round(frames[i + 1].at - s.at) })
  })
  return out
}

for (const end of ['ride', 'early'] as const) {
  for (const key of ['24', '23976', '5994'] as const) {
    test(`${key} ${end}: the last five frames of a quick look, and how long each stays`, async ({ page, browserName }) => {
      test.skip(browserName !== 'webkit' && end === 'early', "Chrome has the one way of stopping")
      const r = RATES[key]
      const f = (1000 * r.den) / r.num
      const rows: string[] = []
      const outside: string[] = []
      const slow: string[] = []
      const shots = [[r.seg, r.seg + 35], [2 * r.seg - 20, 2 * r.seg + 14]]
      // Start inside the second and third fragments, with AAC ahead of video.
      if (process.env.SHOT_B_FRAME_LADDER && r.seg === 48) shots.push([72, 95], [120, 143])
      for (const [a, z] of shots) {
        await open(page, key, a, z, end === 'early' ? { 'ff-end': 'early' } : {})
        for (let play = 0; play < 4; play++) {
          if (play) await replay(page)
          const { seen, worst, engine } = await watch(page, 700)
          const notes = await page.evaluate(() => (window as unknown as { __ffEnds?: Note[] }).__ffEnds ?? [])
          const note = notes[notes.length - 1]
          const h = holds(seen, z)
          const bad = seen.filter((s) => s.n > 0 && (s.n < a || s.n > z)).map((s) => s.n)
          const row = `${a}-${z} play ${play + 1} [${engine}] ${h.map((x) => `${x.frame}:${x.ms}`).join(' ')} rest ${seen[seen.length - 1].n - z} worst refresh ${Math.round(worst)} ${note ? `${note.how} asked ${note.asked} took ${note.took}` : 'no note'}${bad.length ? ` OUTSIDE ${bad.join(',')}` : ''}`
          rows.push(row)
          // An in-range picture alone is insufficient. A replay may still
          // show the parked last frame until its first seek is painted.
          const first = seen.find(s => s.n > 0 && (!play || s.n !== z))?.n
          if (bad.length || first !== a || seen[seen.length - 1].n !== z) {
            outside.push(row + ' first ' + first + ' expected ' + a + ' through ' + z)
          }
          // Held longer than two frames and a refresh, on a machine that was keeping up: a catch before the end.
          const before = h.find((x) => x.frame === -1)
          if (end === 'ride' && worst < 25 && f > 30 && before && before.ms > 2 * f + 17) slow.push(row)
        }
      }
      console.log(`END [${browserName}] ${key} ${end}\n  ${rows.join('\n  ')}`)
      expect(outside, rows.join('\n')).toEqual([])
      expect(slow, rows.join('\n')).toEqual([])
    })
  }
}

for (const pref of ['best', '64', '32', 'auto'] as const) {
  test(`quality ${pref}: a quick look replayed with Space, and what's loaded for it`, async ({ page, browserName }) => {
    const [a, z] = [60, 110]
    await open(page, '24', a, z, { 'ff:quick-look-quality': pref })
    const rows: string[] = []
    const heights: number[] = []
    for (let play = 0; play < 4; play++) {
      const before = asked.length
      if (play) await replay(page)
      const { seen } = await watch(page, 500)
      const shown = seen.filter((s) => s.n > 0)
      const sizes = shown.filter((s, i) => i === 0 || s.h !== shown[i - 1].h).map((s) => `${s.h} from frame ${s.n}`)
      heights.push(...shown.map((s) => s.h))
      rows.push(`play ${play + 1}: ${sizes.join(', ')}; asked for ${asked.slice(before).filter((x) => /m4s|playlist/.test(x)).join(' ') || 'nothing'}`)
    }
    console.log(`REPLAY [${browserName}] ${pref}\n  ${rows.join('\n  ')}`)
    // The rung picked, in every picture of every play; Auto is the player's own choice.
    if (pref !== 'auto') expect([...new Set(heights)], rows.join('\n')).toEqual([pref === '32' ? 32 : 64])
    if (pref !== 'auto') await expect(page.getByLabel('Quality')).toHaveValue(pref)
  })
}

test('the few frames between a shot and the next segment remain seekable', async ({ page }) => {
  await page.goto(`http://localhost:${port}${process.env.WORKSPACE_PREFIX ?? ''}/harness/playback?rate=23976`)
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2)
  const picture = () => page.evaluate(() => {
    const v = document.querySelector('video')!
    if (v.seeking || !v.paused || v.readyState < 2) return -1
    const c = document.createElement('canvas')
    const ctx = c.getContext('2d')!
    ctx.drawImage(v, 0, 0, 12, 1)
    const px = ctx.getImageData(0, 0, 12, 1).data
    let n = 0
    for (let b = 0; b < 12; b++) if (px[b * 4] > 128) n |= 1 << b
    return n
  })
  for (const gap of [1, 2, 3, 4]) {
    const out = 48 * gap - gap
    await page.evaluate(out => {
      const fps = 24000 / 1001
      const w = window as unknown as { __pb: { section(a: number, b: number, fps: number): void }[] }
      w.__pb[0].section((out - 7) / fps, out / fps, fps)
    }, out)
    await expect.poll(picture, { timeout: 5000 }).toBe(out - 1)
    for (let frame = out; frame <= out + gap; frame++) {
      await page.evaluate(n => { document.querySelector('video')!.currentTime = (n + 0.5) * 1001 / 24000 }, frame)
      await expect.poll(picture, { timeout: 3500 }).toBe(frame)
    }
  }
})

test('a Quick Look loop inside one segment keeps restarting at In', async ({ page }) => {
  await open(page, '23976', 54, 76, { 'ff:vfx-preview-loop': '1' })
  const { seen } = await watch(page, 1800, 6500)
  const starts = seen.filter(s => s.n === 54)
  expect(starts.length).toBeGreaterThanOrEqual(4)
  expect(seen.some(s => s.n > 76 || (s.n > 0 && s.n < 54))).toBe(false)
  for (let i = 1; i < starts.length; i++) expect(starts[i].at - starts[i - 1].at).toBeLessThan(2000)
})

test('Quick Look keeps the final picture while playing through the last frame near film end', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Exercises hls.js, not the native Quick Look transport')
  await page.addInitScript(() => {
    document.addEventListener('pause', event => {
      const video = event.target
      if (video instanceof HTMLVideoElement) video.dataset.pauseAt = String(video.currentTime)
    }, true)
  })
  await open(page, '23976', 279, 285)
  const { seen, engine } = await watch(page, 700)
  expect(engine).toBe('hlsjs')
  const frames = seen.map(s => s.n).filter(n => n > 0)
  expect(frames[0]).toBe(279)
  expect(Math.max(...frames)).toBe(285)
  expect(frames.at(-1)).toBe(285)
  const pause = await page.locator('[role="dialog"] video').getAttribute('data-pause-at')
  expect(Number(pause)).toBeGreaterThanOrEqual(286 * 1001 / 24000 - 0.025)
})

test('a seven-frame loop reaching the physical film end restarts on its In', async ({ page }) => {
  await open(page, '24', 281, 287, { 'ff:vfx-preview-loop': '1' })
  const { seen } = await watch(page, 1800, 6500)
  const frames = seen.map(s => s.n).filter(n => n > 0)
  expect(frames[0]).toBe(281)
  expect(Math.min(...frames)).toBe(281)
  expect(Math.max(...frames)).toBe(287)
  expect(frames.filter((n, i) => n === 281 && frames[i - 1] === 287).length).toBeGreaterThanOrEqual(2)
})

test('Quick Look retries a native opening stuck at metadata without exposing another frame', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'Native HLS only')
  // The native decoder can report the requested time but stay in HAVE_METADATA
  // with an unfinished seek. Only a fresh opening clears this simulated stall.
  await page.addInitScript(() => {
    const proto = HTMLMediaElement.prototype
    let openings = 0
    document.addEventListener('loadedmetadata', event => {
      const v = event.target
      if (!(v instanceof HTMLVideoElement) || !v.closest('[role="dialog"]')) return
      v.dataset.openings = String(++openings)
      for (const [key, stuck] of [['seeking', true], ['readyState', 1], ['buffered', { length: 0 }]] as const) {
        const read = Object.getOwnPropertyDescriptor(proto, key)!.get!
        Object.defineProperty(v, key, { configurable: true, get: () => openings === 1 ? stuck : read.call(v) })
      }
    }, true)
  })
  await open(page, '24', 281, 287)
  const { seen } = await watch(page, 400, 9500)
  const video = page.locator('[role="dialog"] video')
  await expect(video).toHaveAttribute('data-openings', '2', {timeout: 1000})
  const frames = seen.map(s => s.n).filter(n => n >= 0)
  expect(frames[0]).toBe(281)
  expect(frames.at(-1)).toBe(287)
  expect(frames.every(n => n >= 281 && n <= 287)).toBe(true)
})
