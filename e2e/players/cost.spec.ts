/** Experiment only: what #428's further players cost, and whether they disturb the player that's heard. */
import { execSync } from 'node:child_process'
import { test } from '@playwright/test'
const mem = () => {
  const rows = execSync('ps -axo pid=,rss=,command=', { maxBuffer: 1e8 }).toString().split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean) as RegExpMatchArray[]
  const sum = (re: RegExp) => Math.round(rows.filter((r) => re.test(r[3]) && !/node|playwright-core\/lib/.test(r[3])).reduce((a, r) => a + Number(r[2]), 0) / 1024)
  let foot = 0
  for (const r of rows) if (/WebKit\.(WebContent|GPU)/.test(r[3]) && /ms-playwright|pw_run|Playwright/i.test(r[3])) {
    try { const m = execSync(`footprint -p ${r[1]} 2>/dev/null | grep -m1 -i "footprint:"`).toString().match(/([\d.]+)\s*(KB|MB|GB)/); if (m) foot += Number(m[1]) * ({ KB: 1 / 1024, MB: 1, GB: 1024 } as Record<string, number>)[m[2]] } catch {}
  }
  return { page: sum(/WebKit\.WebContent|--type=renderer/), gpu: sum(/WebKit\.GPU|--type=gpu-process/), footprint: Math.round(foot) }
}
const FPS: Record<string, number> = { '23976': 24000 / 1001, '24': 24, '25': 25, '2997': 30000 / 1001, '5994': 60000 / 1001 }
for (const rate of Object.keys(FPS)) for (const spares of [0, 3]) test(`${rate} spares ${spares}`, async ({ page, browserName }) => {
  test.setTimeout(180_000)
  await page.goto(`/harness/twin?rate=${rate}&spares=${spares}`)
  await page.waitForFunction(() => { const v = Array.from(document.querySelectorAll('video')); return v.length >= 2 && v.every((x) => x.readyState >= 3 && !x.seeking) })
  await page.waitForTimeout(1500)
  const before = mem()
  const secs = 45
  await page.evaluate(() => {
    const w = window as unknown as { __c: { stalls: number; off: number[]; last: number; at: number; t: number; rounds: number } ; __twin: () => { mark: (r: unknown) => void } }
    w.__twin().mark({ old: { in: 86400 + 20, out: 86400 + 480 }, new: { in: 90100 + 20, out: 90100 + 480 } })
    const v = document.querySelectorAll('[data-stage]')[1].querySelector('video')!
    v.muted = false
    w.__c = { stalls: 0, off: [], last: -1, at: 0, t: 0, rounds: 0 }
    let base: [number, number] | null = null, since = 0
    const look = (now: number) => {
      const c = w.__c, t = v.currentTime
      if (v.paused || v.seeking || t < c.last) { if (t < c.last) c.rounds++; base = null; since = now }
      else if (now - since > 1500) {
        if (!base) base = [now, t]
        const off = ((t - base[1]) - (now - base[0]) / 1000) * 1000
        c.off.push(off)
        if (t === c.last && now - c.at > 60) { c.stalls++; c.at = now }
        if (t !== c.last) c.at = now
      }
      c.last = t
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await page.waitForTimeout(500)
  await page.keyboard.press('\\')
  await page.keyboard.press(' ')
  const peaks: ReturnType<typeof mem>[] = []
  for (let i = 0; i < 9; i++) { await page.waitForTimeout((secs / 9) * 1000); peaks.push(mem()) }
  const c = await page.evaluate(() => {
    const c = (window as unknown as { __c: { stalls: number; off: number[]; rounds: number } }).__c
    const v = document.querySelectorAll('[data-stage]')[1].querySelector('video')!
    const q = v.getVideoPlaybackQuality?.()
    const o = [...c.off].sort((a, b) => a - b)
    return { rounds: c.rounds, stalls: c.stalls, low: o[Math.floor(o.length * 0.01)], high: o[Math.floor(o.length * 0.99)], dropped: q?.droppedVideoFrames, total: q?.totalVideoFrames }
  })
  const top = (k: 'page' | 'gpu' | 'footprint') => Math.max(...peaks.map((p) => p[k]))
  console.log(`COST ${browserName} ${rate} spares ${spares}: page ${before.page} -> ${peaks.map((p) => p.page).join(' ')} (most ${top('page')}) MB; gpu ${before.gpu} -> most ${top('gpu')}; footprint ${before.footprint} -> ${peaks.map((p) => p.footprint).join(' ')}; heard player: ${c.rounds} rounds, stood ${c.stalls} times, clock off ${c.low?.toFixed(0)} to ${c.high?.toFixed(0)} ms, dropped ${c.dropped} of ${c.total}`)
})
