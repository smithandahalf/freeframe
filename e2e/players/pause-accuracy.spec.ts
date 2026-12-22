import { expect, test, type Page } from '@playwright/test'

/**
 * After a pause, the frame on screen is authoritative (fork): the timecode,
 * the shared playhead that comments and annotations take (and so exported
 * markers), the Universal Playhead, frame steps, and In/Out all say the
 * frame in the picture. Read from the picture itself (each frame shows its
 * number), at every rate, in WebKit and Chromium.
 */

type Rate = { key: string; num: number; den: number }
const RATES: Rate[] = [
  { key: '24', num: 24, den: 1 },
  { key: '23976', num: 24000, den: 1001 },
  { key: '25', num: 25, den: 1 },
  { key: '2997', num: 30000, den: 1001 },
  { key: '30', num: 30, den: 1 },
  { key: '5994', num: 60000, den: 1001 },
  { key: '60', num: 60, den: 1 },
]
const frameOfTime = (r: Rate, t: number) => Math.floor((t * r.num) / r.den + 1e-6)

/** The picture's frame number, once it has stopped changing. */
async function picture(page: Page, testId: string) {
  return page.evaluate(async (id) => {
    const v = document.querySelector<HTMLVideoElement>(`[data-testid="${id}"]`) ?? document.querySelector<HTMLVideoElement>('video')!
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
    let last = -1
    let same = 0
    for (let i = 0; i < 60 && same < 6; i++) {
      await new Promise((r) => setTimeout(r, 25))
      const n = read()
      same = n === last && !v.seeking ? same + 1 : 0
      last = n
    }
    return { frame: last, time: v.currentTime, paused: v.paused }
  }, testId)
}

async function ready(page: Page) {
  await expect
    .poll(() => page.evaluate(() => {
      const v = document.querySelector('video')
      return !!v && v.readyState >= 2 && Number.isFinite(v.duration)
    }), { timeout: 20_000 })
    .toBe(true)
}

for (const r of RATES) {
  test(`${r.key}: after a pause, the timecode, the comment playhead and playing on all say the frame on screen`, async ({ page, browserName }) => {
    await page.goto(`/harness/playback?rate=${r.key}&start=20`)
    await ready(page)
    const rows: string[] = []
    const wrong: string[] = []
    for (let i = 0; i < 6; i++) {
      // Play a little (a different length each time), then pause, and read
      // the shared playhead the moment the pause is handled: what a comment
      // begun right then would take.
      const immediate = await page.evaluate(
        (ms) =>
          new Promise<number>((resolve) => {
            const v = document.querySelector('video')!
            const w = window as unknown as { __pb: { play: () => void; pause: () => void }[]; __playhead: () => number }
            w.__pb[0].play()
            setTimeout(() => {
              v.addEventListener('pause', () => queueMicrotask(() => resolve(w.__playhead())), { once: true })
              w.__pb[0].pause()
            }, ms)
          }),
        180 + i * 73,
      )
      const shot = await picture(page, 'video-0')
      const s = await page.evaluate(() => {
        const w = window as unknown as { __pbState: { currentTime: number }[]; __playhead: () => number }
        return { display: w.__pbState[0].currentTime, playhead: w.__playhead() }
      })
      const P = shot.frame
      const got = {
        timecode: frameOfTime(r, s.display),
        playhead: frameOfTime(r, s.playhead),
        immediately: frameOfTime(r, immediate),
        time: frameOfTime(r, shot.time),
      }
      rows.push(`pause ${i + 1}: picture ${P}, timecode ${got.timecode}, comment playhead ${got.playhead} (at the pause: ${got.immediately}), element time ${got.time}`)
      if (got.timecode !== P) wrong.push(`pause ${i + 1}: timecode ${got.timecode}, picture ${P}`)
      if (got.playhead !== P) wrong.push(`pause ${i + 1}: comment playhead ${got.playhead}, picture ${P}`)
      if (got.time !== P) wrong.push(`pause ${i + 1}: element time ${got.time}, picture ${P}`)
      // Playing on: never back to an earlier frame.
      const resumed = await page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const v = document.querySelector('video')! as HTMLVideoElement & { requestVideoFrameCallback: (cb: (n: number, m: { mediaTime: number }) => void) => number }
            v.requestVideoFrameCallback((_n, m) => resolve(m.mediaTime))
            ;(window as unknown as { __pb: { play: () => void }[] }).__pb[0].play()
          }),
      )
      const firstOn = Math.round((resumed * r.num) / r.den)
      if (firstOn < P) wrong.push(`pause ${i + 1}: playing on presented ${firstOn} first, before the paused picture ${P}`)
      await page.evaluate(() => (window as unknown as { __pb: { pause: () => void }[] }).__pb[0].pause())
      await picture(page, 'video-0')
    }
    console.log(`PAUSE [${browserName}] ${r.key}\n  ${rows.join('\n  ')}`)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}

for (const r of RATES.filter((x) => ['24', '23976', '25', '5994'].includes(x.key))) {
  test(`${r.key}: editorial player: rapid play/pause, a step straight after pausing, In/Out and the Universal Playhead`, async ({ page, browserName }) => {
    await page.goto(`/harness/playback?rate=${r.key}&mark=1`)
    await ready(page)
    const rows: string[] = []
    const wrong: string[] = []
    const mp = (call: string, ...args: unknown[]) =>
      page.evaluate(({ call, args }) => (window as unknown as { __mp: Record<string, (...a: unknown[]) => unknown> }).__mp[call](...args), { call, args })

    // Rapid play/pause: each pause ends with the time in the picture's frame.
    for (let i = 0; i < 8; i++) {
      await mp('toggle')
      await page.waitForTimeout(60 + ((i * 37) % 120))
      await mp('toggle')
      const p = await picture(page, '')
      const t = frameOfTime(r, p.time)
      if (!p.paused) wrong.push(`rapid ${i + 1}: still playing`)
      if (t !== p.frame) wrong.push(`rapid ${i + 1}: time in ${t}, picture ${p.frame}`)
    }
    rows.push('rapid play/pause: 8 pauses checked')

    // A step straight after pausing: one frame on from the picture.
    for (const dir of [1, -1]) {
      await mp('toggle')
      await page.waitForTimeout(400)
      const seenAtPause = await page.evaluate(
        (d) =>
          new Promise<number>((resolve) => {
            const w = window as unknown as { __mp: { video: () => HTMLVideoElement; step: (n: number) => void } }
            const v = w.__mp.video()
            const c = document.createElement('canvas')
            c.width = 384
            c.height = 64
            const g = c.getContext('2d', { willReadFrequently: true })!
            v.pause()
            // The picture at the instant of the step.
            g.drawImage(v, 0, 0, 384, 64)
            const px = g.getImageData(0, 24, 384, 1).data
            let n = 0
            for (let b = 0; b < 12; b++) if (px[Math.floor(((b + 0.5) * 384) / 12) * 4] > 128) n |= 1 << b
            w.__mp.step(d)
            resolve(n)
          }),
        dir,
      )
      const after = await picture(page, '')
      rows.push(`pause then step ${dir > 0 ? '+1' : '-1'} at once: picture was ${seenAtPause}, now ${after.frame}`)
      if (after.frame !== seenAtPause + dir) wrong.push(`step ${dir} straight after pause: ${seenAtPause} → ${after.frame}`)
    }

    // In and Out after a pause: In at the picture's frame's start, Out at its end.
    await mp('toggle')
    await page.waitForTimeout(500)
    await mp('toggle')
    const P = (await picture(page, '')).frame
    await mp('markIn')
    await mp('markOut')
    const marks = await page.evaluate(() => (window as unknown as { __marks: { in: number; out: number } }).__marks)
    const inF = (marks.in * r.num) / r.den
    const outF = (marks.out * r.num) / r.den
    rows.push(`marks after a pause on ${P}: In ${inF.toFixed(6)}, Out ${outF.toFixed(6)} (frames)`)
    if (Math.abs(inF - P) > 1e-6) wrong.push(`In at frame ${inF}, picture ${P}`)
    if (Math.abs(outF - (P + 1)) > 1e-6) wrong.push(`Out at frame ${outF}, want ${P + 1} (the end of ${P})`)

    // On a frame's middle (where seeks and steps land): In is that frame, not the next.
    await mp('seek', (P - 5 + 0.5) * (r.den / r.num))
    const Q = (await picture(page, '')).frame
    await mp('markIn')
    const m2 = await page.evaluate(() => (window as unknown as { __marks: { in: number } }).__marks)
    if (Math.abs((m2.in * r.num) / r.den - Q) > 1e-6) wrong.push(`In on a frame's middle: ${(m2.in * r.num) / r.den}, picture ${Q}`)

    // The Universal Playhead remembers the frame on screen.
    await mp('toggle')
    await page.waitForTimeout(450)
    await mp('toggle')
    const R = (await picture(page, '')).frame
    const remembered = await page.evaluate(() => (window as unknown as { __remembered: () => number | null }).__remembered())
    const rf = remembered === null ? null : frameOfTime(r, remembered)
    rows.push(`Universal Playhead after a pause on ${R}: ${rf}`)
    if (rf !== R) wrong.push(`Universal Playhead ${rf}, picture ${R}`)

    console.log(`PAUSE-TOOLS [${browserName}] ${r.key}\n  ${rows.join('\n  ')}`)
    expect(wrong, rows.join('\n')).toEqual([])
  })
}
