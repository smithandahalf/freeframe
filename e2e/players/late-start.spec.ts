import { expect, test, type Page } from '@playwright/test'

/** Test only: the shot lab's own order, with what the player was doing when a
 *  shot's first picture is a later frame of it. */
test.describe.configure({ timeout: 900_000 })
const SEG = 48
const LENGTHS = [1, 2, 3, 7, 13, 26]
function shotAt(i: number) {
  const edge = SEG * (1 + ((i * 2 + (i >> 2)) % 4))
  const a = [edge, edge - 1, edge + 1, 13 + ((i * 53) % (SEG * 4))][i % 4]
  return { a, b: a + LENGTHS[(i * 5 + (i >> 2)) % LENGTHS.length] }
}
const EDGES = [47, 95, 143, 191, 60, 84, 108, 172, 47, 95, 143, 191, 60, 95]

async function open(page: Page) {
  await page.goto('/harness/playback?rate=24')
  await page.waitForFunction(() => {
    const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')
    return !!v && v.readyState >= 2 && v.duration > 0
  })
  await page.waitForTimeout(700)
}

async function shot(page: Page, how: string, a: number, b: number) {
  return page.evaluate(
    ({ how, a, b }) =>
      new Promise<{ ok: boolean; line: string }>((resolve) => {
        const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
        const api = (window as unknown as { __pb: { seek: (t: number) => void; section: (a: number, b: number, fps: number) => void }[] }).__pb[0]
        v.muted = true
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
        const buf = () => [...Array(v.buffered.length).keys()].map((i) => `${(v.buffered.start(i) * 24).toFixed(1)}-${(v.buffered.end(i) * 24).toFixed(1)}`).join(',')
        const old = read()
        const from = `${old} [${buf()}] ${v.videoWidth}`
        const seen: { n: number; at: number }[] = []
        const log: string[] = []
        const t0 = performance.now()
        const say = (s: string) => log.push(`${Math.round(performance.now() - t0)}:${s}`)
        const note = (e: Event) => say(`${e.type}@${(v.currentTime * 24).toFixed(3)}${e.type === 'seeked' ? `[${buf()}]` : ''}`)
        const kinds = ['seeking', 'seeked', 'play', 'playing', 'pause', 'waiting', 'resize']
        for (const k of kinds) v.addEventListener(k, note)
        const vf = v as HTMLVideoElement & { requestVideoFrameCallback: (cb: (n: number, m: { mediaTime: number }) => void) => number }
        let on = true
        const reported = (_n: number, m: { mediaTime: number }) => {
          if (!on) return
          say(`frame${(m.mediaTime * 24).toFixed(2)}`)
          vf.requestVideoFrameCallback(reported)
        }
        vf.requestVideoFrameCallback(reported)
        let lastTick = t0
        const look = () => {
          if (!on) return
          requestAnimationFrame(look)
          const now = performance.now()
          if (now - lastTick > 40) say(`GAP${Math.round(now - lastTick)}`)
          lastTick = now
          const n = read()
          if (seen[seen.length - 1]?.n !== n) {
            seen.push({ n, at: Math.round(now - t0) })
            say(`see${n}(t${(v.currentTime * 24).toFixed(2)}${v.seeking ? 's' : ''})`)
          }
        }
        requestAnimationFrame(look)
        if (how === 'click') api.seek((a + 0.5) / 24)
        else api.section(a / 24, b / 24, 24)
        setTimeout(() => {
          on = false
          for (const k of kinds) v.removeEventListener(k, note)
          const first = seen.find((x) => x.n !== old)?.n ?? old
          const rest = seen[seen.length - 1]?.n
          const ok = first === a && rest === (how === 'click' ? a : b - 1)
          resolve({ ok, line: `${how} ${a}-${b - 1}: first ${first}, rests ${rest}; from ${from}; ${log.slice(0, 26).join(' ')}` })
        }, 900 + (how === 'click' ? 0 : ((b - a) * 1000) / 24))
      }),
    { how, a, b },
  )
}

for (const how of ['click', 'double']) {
  test(`${how}: the lab's order`, async ({ page }) => {
    const late: string[] = []
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 36; i++) {
        if (i % 3 !== 2) await open(page)
        const { a, b } = shotAt(i)
        const r = await shot(page, how, a, b)
        if (!r.ok) late.push(`round ${round} i${i} ${i % 3 !== 2 ? 'new' : 'used'} ${r.line}`)
      }
    }
    console.log(`LATE ${how}: ${late.length} of 108\n${late.join('\n')}`)
    expect(true).toBe(true)
  })
  test(`${how}: segment ends and middles, a used player`, async ({ page }) => {
    const late: string[] = []
    await open(page)
    for (let round = 0; round < 5; round++) {
      for (const a of EDGES) {
        const r = await shot(page, how, a, a + 7)
        if (!r.ok) late.push(`round ${round} ${r.line}`)
      }
    }
    console.log(`LATE used ${how}: ${late.length} of ${5 * EDGES.length}\n${late.join('\n')}`)
  })
}
