import { expect, test } from '@playwright/test'

/**
 * Whether the browser reports the frames it presents (fork, #391), and what
 * silences it. The first test is a measurement on a bare <video> playing
 * Safari's own HLS: a request made before the film loads, the same taken back
 * and made afresh once it plays, and one first made as it plays. The second
 * holds our players to it: frames are reported while they play, however early
 * something began following them.
 */
test('bare video: frames reported by when the request was made (measurement)', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', "Safari's own HLS")
  await page.goto('/harness/playback?rate=24')
  const rows: string[] = []
  for (const mode of ['early', 'early, a second as it plays', 'early, then afresh', 'late']) {
    for (let run = 0; run < 3; run++) {
      const n = await page.evaluate(
        (mode) =>
          new Promise<string>((resolve) => {
            type VF = HTMLVideoElement & { requestVideoFrameCallback: (cb: () => void) => number; cancelVideoFrameCallback: (h: number) => void }
            const v = document.createElement('video') as VF
            v.muted = true
            v.playsInline = true
            v.preload = 'auto'
            v.style.cssText = 'width:384px;height:64px;display:block'
            document.body.appendChild(v)
            let count = 0
            let h = 0
            const loop = () => {
              count++
              h = v.requestVideoFrameCallback(loop)
            }
            if (mode !== 'late') h = v.requestVideoFrameCallback(loop)
            v.addEventListener('playing', () => {
              if (mode === 'late') h = v.requestVideoFrameCallback(loop)
              if (mode === 'early, a second as it plays') {
                const other = () => v.requestVideoFrameCallback(other)
                other()
              }
              if (mode === 'early, then afresh') {
                v.cancelVideoFrameCallback(h)
                h = v.requestVideoFrameCallback(loop)
              }
              const from = count
              setTimeout(() => {
                resolve(`${count - from} frames in 1.5 s (${from} before playing), time ${v.currentTime.toFixed(2)}`)
                v.remove()
              }, 1500)
            }, { once: true })
            v.src = '/harness/ladder/r24/master.m3u8'
            v.addEventListener('canplay', () => setTimeout(() => void v.play(), 300), { once: true })
            setTimeout(() => resolve('never played'), 12000)
          }),
        mode,
      )
      rows.push(`${mode}: ${n}`)
    }
  }
  console.log(`FRAME REPORTS [${browserName}]\n  ${rows.join('\n  ')}`)
})

for (const start of [0, 200]) {
  test(`our players: frames are reported while playing, opened at ${start}`, async ({ page, browserName }) => {
    await page.goto(`/harness/playback?rate=24&start=${start}`)
    const v = page.locator('[data-testid="video-0"]')
    await expect.poll(() => v.evaluate((x: HTMLVideoElement) => x.readyState), { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
    const got = await page.evaluate(async () => {
      const pb = (window as unknown as { __pb: { play: () => void; pause: () => void; frames: () => { reported: number; revived: number } }[] }).__pb[0]
      const before = pb.frames().reported
      pb.play()
      await new Promise((r) => setTimeout(r, 2000))
      pb.pause()
      const f = pb.frames()
      return { n: f.reported - before, revived: f.revived }
    })
    console.log(`PLAYER FRAMES [${browserName}] opened at ${start}: ${got.n} in 2 s, asked afresh after going quiet ${got.revived} times`)
    expect(got.n).toBeGreaterThan(12)
  })
}
