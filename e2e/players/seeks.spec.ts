import { expect, test, type Page } from '@playwright/test'

/**
 * Investigation (fork, #386): after a seek, is the picture the frame the
 * element's time says? A bare video element (no player of ours), hls.js or
 * Safari's own HLS, frame-numbered clips at 23.976, 24 and 25, opened at the
 * start or partway into the second segment, then seeks backwards and
 * forwards across the segment (and keyframe) boundary. Each result is read
 * three ways: the element's time, the presented frame's media time
 * (requestVideoFrameCallback) and the picture itself. Every case runs and is
 * logged; the test fails if any picture is wrong.
 */

type Clip = { name: string; path: string; num: number; den: number; seg: number }
const CLIPS: Clip[] = [
  { name: '23.976 (original fixture)', path: 'frames', num: 24000, den: 1001, seg: 48 },
  { name: '23.976', path: 'rate-clips/r23976', num: 24000, den: 1001, seg: 48 },
  { name: '24', path: 'rate-clips/r24', num: 24, den: 1, seg: 48 },
  { name: '25', path: 'rate-clips/r25', num: 25, den: 1, seg: 50 },
]

const mid = (c: Clip, f: number) => ((f + 0.5) * c.den) / c.num

async function open(page: Page, c: Clip, engine: string, start: number, hole: string) {
  await page.goto(`/harness/seeks?clip=${c.path}&engine=${engine}&start=${start}${hole === 'fix' ? '&fix=1' : hole === 'prefetch' ? '&prefetch=1' : hole === 'default' ? '' : `&hole=${hole}`}`)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __ready?: boolean }).__ready === true), { timeout: 20_000 }).toBe(true)
  return page.evaluate(() => (window as unknown as { __engine?: string }).__engine)
}

/** Seek, then read: the element's time, the presented frame's media time, the picture. */
async function seekAndRead(page: Page, t: number) {
  return page.evaluate(async (time) => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="bare"]')!
    type VF = HTMLVideoElement & { requestVideoFrameCallback?: (cb: (n: number, m: { mediaTime: number; presentedFrames: number }) => void) => number }
    const vf = v as VF
    let presented: number | null = null
    const framePromise = vf.requestVideoFrameCallback
      ? new Promise<void>((r) => vf.requestVideoFrameCallback!((_n, m) => { presented = m.mediaTime; r() }))
      : Promise.resolve()
    await new Promise<void>((r) => {
      v.addEventListener('seeked', () => r(), { once: true })
      const seek = (window as unknown as { __seek?: (t: number) => void }).__seek
      if (seek) seek(time)
      else v.currentTime = time
    })
    // Wait for a presented frame where the engine reports one (bounded: a
    // paused element may present nothing new if the frame didn't change).
    await Promise.race([framePromise, new Promise((r) => setTimeout(r, 1500))])
    const c = document.createElement('canvas')
    c.width = 384
    c.height = 64
    const g = c.getContext('2d')!
    const read = () => {
      g.drawImage(v, 0, 0, 384, 64)
      let n = 0
      for (let b = 0; b < 12; b++) if (g.getImageData(Math.floor(((b + 0.5) * 384) / 12), 24, 1, 1).data[0] > 128) n |= 1 << b
      return n
    }
    let prev = -1
    let shown = -1
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 50))
      shown = read()
      if (shown === prev && !v.seeking) break
      prev = shown
    }
    const buffered = [...Array(v.buffered.length)].map((_, i) => `${v.buffered.start(i).toFixed(3)}-${v.buffered.end(i).toFixed(3)}`).join(',')
    return { time: v.currentTime, presented, shown, buffered, readyState: v.readyState, fixes: (window as unknown as { __fixes?: number }).__fixes ?? 0 }
  }, t)
}

const CASES: [string, string][] = [['native', 'default'], ['hlsjs', 'default'], ['hlsjs', 'fix'], ['hlsjs', 'prefetch']]
for (const c of CLIPS) {
  for (const [engine, hole] of CASES) {
    for (const startFrame of [0, null]) {
      const label = `${c.name}, ${engine}${engine === 'hlsjs' ? ` maxBufferHole ${hole}` : ''}, opened ${startFrame === 0 ? 'at the start' : 'in the second segment'}`
      test(label, async ({ page, browserName }) => {
        test.skip(engine === 'native' && browserName !== 'webkit', 'native HLS is WebKit only')
        const start = startFrame === 0 ? 0 : mid(c, c.seg + 22)
        const used = await open(page, c, engine, start, hole)
        // Backwards across the boundary to the end of segment 1, then across
        // it forwards, back again, the start, and forward far.
        const targets = [c.seg - 2, c.seg - 1, c.seg, c.seg + 1, c.seg - 2, 3, c.seg + 22, c.seg - 1]
        const rows: string[] = []
        let wrong = 0
        for (const f of targets) {
          const r = await seekAndRead(page, mid(c, f))
          const presentedFrame = r.presented === null ? null : Math.floor((r.presented * c.num) / c.den + 1e-6)
          const ok = r.shown === f
          if (!ok) wrong++
          rows.push(`${ok ? 'ok   ' : 'WRONG'} want ${f} shown ${r.shown} presented ${presentedFrame ?? '-'} time ${r.time.toFixed(4)} buffered ${r.buffered} rs ${r.readyState} fixes ${r.fixes}`)
        }
        console.log(`SEEKS [${browserName}] ${label} (engine used: ${used})\n  ${rows.join('\n  ')}`)
        expect.soft(wrong, rows.join('\n')).toBe(0)
      })
    }
  }
}
