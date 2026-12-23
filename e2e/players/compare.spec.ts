import { test, type Page } from '@playwright/test'

/** Not for merging: production's quick look beside #396's, shot by shot, taking turns. */
const S = 48
const SHOTS: [number, number][] = [
  [S, S + 11], [2 * S - 1, 2 * S + 5], [S + 7, S + 8], [3 * S - 4, 3 * S - 1], [S + 20, S + 45], [2 * S, 2 * S + 2],
  [2 * S + 1, 2 * S + 13], [3 * S, 3 * S + 6], [3 * S - 1, 3 * S + 24], [2 * S + 17, 2 * S + 20], [S + 30, S + 41], [3 * S + 9, 3 * S + 15],
]
type Row = { ui: string; from: number; rest: number; neighbour: boolean; before: boolean; black: boolean; pace: number; seen: string }

async function one(page: Page, ui: string, a: number, z: number): Promise<Row> {
  await page.goto(`/harness/look?ui=${ui}&shot=${a}-${z}`)
  const got = await page.evaluate(
    ({ ms }) =>
      new Promise<{ seen: number[]; rest: number; pace: number }>((resolve) => {
        const c = document.createElement('canvas')
        c.width = 384
        c.height = 64
        const g = c.getContext('2d', { willReadFrequently: true })!
        const seen: number[] = []
        const t0 = performance.now()
        let since = 0
        let ticks = 0
        const tick = () => {
          ticks++
          const v = document.querySelector<HTMLVideoElement>('[role="dialog"] video')
          const covered = Number((v?.nextElementSibling as HTMLElement | null)?.style.opacity || 0) > 0.5
          let n = -1
          if (v && v.readyState >= 2) {
            g.drawImage(v, 0, 0, 384, 64)
            const px = g.getImageData(0, 24, 384, 1).data
            n = 0
            for (let b = 0; b < 12; b++) if (px[Math.floor((b + 0.5) * 32) * 4] > 128) n |= 1 << b
          }
          if (covered) {
            if (since && seen[seen.length - 1] !== -1) seen.push(-1)
          } else if (n > 0) {
            if (!since) since = performance.now()
            if (seen[seen.length - 1] !== n) seen.push(n)
          }
          if ((since && performance.now() - since > ms + 1300) || performance.now() - t0 > 15000) resolve({ seen, rest: covered ? -1 : n, pace: (ticks * 1000) / (performance.now() - t0) })
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
    { ms: ((z + 1 - a) * 1000) / 24 },
  )
  return {
    ui, from: got.seen[0] ?? -1, rest: got.rest, neighbour: got.seen.some((n) => n > z), before: got.seen.some((n) => n >= 0 && n < a),
    black: got.seen.includes(-1), pace: got.pace, seen: `${a}-${z}: ${got.seen.join(',')} rest ${got.rest}`,
  }
}

for (const cpu of [1, 4]) {
  test(`before and after, processor slowed ${cpu}x`, async ({ page }) => {
    test.setTimeout(20 * 60_000)
    await page.addInitScript(() => localStorage.setItem('ff:vfx-preview-muted', '1'))
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu })
    const rows: (Row & { a: number; z: number })[] = []
    let turn = 0
    for (let round = 0; round < 5; round++) {
      for (const [a, z] of SHOTS) {
        const order = turn++ % 2 ? ['after', 'before'] : ['before', 'after']
        for (const ui of order) rows.push({ ...(await one(page, ui, a, z)), a, z })
      }
    }
    for (const ui of ['before', 'after']) {
      const mine = rows.filter((r) => r.ui === ui)
      const n = (f: (r: (typeof rows)[number]) => boolean) => mine.filter(f).length
      const pace = mine.map((r) => r.pace).sort((x, y) => x - y)[mine.length >> 1]
      console.log(`COMPARE cpu ${cpu}x ${ui.padEnd(6)}: ${mine.length} shots; first frame missed ${n((r) => r.from !== r.a)}; last frame wrong ${n((r) => r.rest !== r.z)} (short ${n((r) => r.rest >= 0 && r.rest < r.z)}); next shot seen ${n((r) => r.neighbour)}; shot before seen ${n((r) => r.before)}; black blink ${n((r) => r.black)}; all right ${n((r) => r.from === r.a && r.rest === r.z && !r.neighbour && !r.before && !r.black)}; ${pace.toFixed(0)} refreshes/s`)
      console.log(mine.filter((r) => r.from !== r.a || r.rest !== r.z || r.neighbour || r.before || r.black).map((r) => `COMPARE   ${ui} ${r.seen}`).join('\n'))
    }
  })
}
