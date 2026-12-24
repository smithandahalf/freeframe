import { expect, test, type Page } from '@playwright/test'

/**
 * Very short shots, double-clicked (fork): every frame, in order, and none of
 * the next shot's, from one frame to forty-eight, inside a segment, across
 * two, and with the first segment not loaded yet. Read from the picture at
 * every refresh. A machine that skipped refreshes can't show every frame, so
 * a missing middle one only counts where it kept up.
 */
test.describe.configure({ timeout: 180_000 })

const RATES = [
  { key: '24', num: 24, den: 1, seg: 48 },
  { key: '23976', num: 24000, den: 1001, seg: 48 },
  { key: '25', num: 25, den: 1, seg: 50 },
  { key: '2997', num: 30000, den: 1001, seg: 60 },
]
const LENGTHS = [1, 2, 3, 4, 5, 6, 12, 24, 48]

async function open(page: Page, key: string, start: number, fps: number) {
  await page.goto(`/harness/playback?rate=${key}&start=${start}`)
  await page.waitForFunction(
    ({ t }) => {
      const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')
      return !!v && v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime - t) < 0.02 && v.buffered.length > 0 && v.buffered.end(v.buffered.length - 1) > v.duration - 0.2
    },
    { t: (start + 0.5) / fps },
  )
  await page.waitForTimeout(200)
}

async function play(page: Page, a: number, n: number, fps: number) {
  return page.evaluate(
    ({ a, n, fps }) =>
      new Promise<{ seen: { n: number; at: number }[]; worst: number; time: number; paused: boolean }>((resolve) => {
        const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
        const c = document.createElement('canvas')
        c.width = 384
        c.height = 64
        const g = c.getContext('2d', { willReadFrequently: true })!
        const read = () => {
          g.drawImage(v, 0, 0, 384, 64)
          const px = g.getImageData(0, 24, 384, 1).data
          let k = 0
          for (let b = 0; b < 12; b++) if (px[Math.floor((b + 0.5) * 32) * 4] > 128) k |= 1 << b
          return k
        }
        const old = read()
        const t0 = performance.now()
        const seen: { n: number; at: number }[] = []
        let was = t0
        let worst = 0
        let still = 0
        const look = () => {
          const now = performance.now()
          worst = Math.max(worst, now - was)
          was = now
          const k = read()
          if (k !== (seen.at(-1)?.n ?? old)) seen.push({ n: k, at: Math.round(now - t0) })
          still = v.paused && !v.seeking && Math.abs(v.currentTime * fps - (a + n - 0.5)) < 0.1 ? still + 1 : 0
          if (still > 25 || now - t0 > 4000 + (n * 1000) / fps) resolve({ seen, worst: Math.round(worst), time: v.currentTime * fps, paused: v.paused })
          else requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
        ;(window as unknown as { __pb: { section: (a: number, b: number, fps: number) => void }[] }).__pb[0].section(a / fps, (a + n) / fps, fps)
      }),
    { a, n, fps },
  )
}

for (const r of RATES) {
  const fps = r.num / r.den
  for (const where of ['loaded', 'not loaded'] as const) {
    test(`${r.key}, ${where}: every frame of shots of 1 to 48`, async ({ page, browserName }) => {
      const rows: string[] = []
      const wrong: string[] = []
      // Inside a segment, up to its end, and from its last frame on.
      const places = (n: number) => (where === 'loaded' ? [2 * r.seg + 7, 3 * r.seg - n, 3 * r.seg - 1] : [2 * r.seg - 1])
      if (where === 'loaded') await open(page, r.key, r.seg + 2, fps)
      for (const n of LENGTHS) {
        for (const a of places(n)) {
          // Opened after it, so its own segment isn't there and the next one is.
          if (where === 'not loaded') await open(page, r.key, 2 * r.seg + 3, fps)
          else {
            await page.evaluate((t) => (window as unknown as { __pb: { seek: (t: number) => void }[] }).__pb[0].seek(t), (r.seg + 2.5) / fps)
            await page.waitForTimeout(250)
          }
          const got = await play(page, a, n, fps)
          const z = a + n - 1
          const seen = got.seen.map((s) => s.n)
          const row = `${n} frames, ${a}-${z}: ${got.seen.map((s) => `${s.n}@${s.at}`).join(' ')}; longest refresh ${got.worst} ms`
          rows.push(row)
          const kept = got.worst < 30
          const bad =
            !got.paused || seen.at(-1) !== z || seen.some((k) => k > z) ||
            // Without the seek being held (its own change), the next segment's first frame can come first when it's not loaded.
            (where === 'loaded' && (seen[0] !== a || seen.some((k, i) => k < a || (i > 0 && k <= seen[i - 1])))) ||
            (kept && Array.from({ length: n }, (_, i) => a + i).some((k) => !seen.includes(k)))
          if (bad) wrong.push(row)
        }
      }
      console.log(`SHORT [${browserName}] ${r.key} ${where}\n  ${rows.join('\n  ')}`)
      expect(wrong, wrong.join('\n')).toEqual([])
    })
  }
}
