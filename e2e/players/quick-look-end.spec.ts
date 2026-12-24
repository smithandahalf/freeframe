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
      const body = await readFile(path.join(root, name))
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
async function watch(page: Page, rest: number, cap = 20_000, again = false): Promise<{ seen: Sample[]; worst: number; engine: string }> {
  return page.evaluate(
    ({ rest, cap, again }) =>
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
          const cover = v?.nextElementSibling as HTMLElement | null
          let n = -1
          const open = Number(cover?.style.opacity || 0) < 0.5
          // Played again, Chrome isn't "ready" during the seek, with the picture
          // before still up: nothing to read, and not black. Covered is.
          if (again && v && open && v.readyState < 2) {
            requestAnimationFrame(tick)
            return
          }
          if (v && v.readyState >= 2 && open) {
            g.drawImage(v, 0, 0, 384, 64)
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
    { rest, cap, again },
  )
}

async function open(page: Page, key: Key, a: number, z: number, store: Record<string, string> = {}) {
  await page.addInitScript((s) => {
    for (const [k, v] of Object.entries({ 'ff:vfx-preview-muted': '1', ...s })) localStorage.setItem(k, v)
  }, store)
  asked = []
  await page.goto(`http://localhost:${port}/harness/playback?rate=${key}&look=${a}-${z}`)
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
      for (const [a, z] of [[r.seg, r.seg + 35], [2 * r.seg - 20, 2 * r.seg + 14]]) {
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
          if (bad.length) outside.push(row)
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

for (const key of ['24', '23976'] as const) {
  test(`${key}: played again, a quick look never goes black`, async ({ page, browserName }) => {
    const r = RATES[key]
    const [a, z] = [2 * r.seg - 5, 2 * r.seg + 18]
    await open(page, key, a, z)
    await watch(page, 500)
    const press = async (keys: string[], gap: number) => {
      const seeing = watch(page, 700, 20_000, true)
      for (const k of keys) {
        await page.keyboard.press(k)
        if (gap) await page.waitForTimeout(gap)
      }
      return (await seeing).seen
    }
    const rows: string[] = []
    const wrong: string[] = []
    for (const [name, keys, gap] of [['R', ['r'], 0], ['R again', ['r'], 0], ['Space', [' '], 0], ['R three times at once', ['r', 'r', 'r'], 0], ['R while it plays', ['r', 'r', 'r'], 300], ['R, paused while it starts', ['r', ' '], 0]] as const) {
      const seen = await press([...keys], gap)
      const t = seen[0].at
      const row = `${name}: ${seen.map((s) => `${s.n}@${Math.round(s.at - t)}`).join(' ')}`
      rows.push(row)
      const stopped = name.startsWith('R, paused')
      const first = seen.findIndex((s) => s.n === a)
      if (seen.some((s) => s.n < a || s.n > z) || first < 0 || first > 1 || (!stopped && seen[seen.length - 1].n !== z) || (stopped && seen[seen.length - 1].n > a + 2)) wrong.push(row)
    }
    console.log(`AGAIN [${browserName}] ${key}\n  ${rows.join('\n  ')}`)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}
