/** Experiment only: what getting going again costs the player that's heard, stopped for the move or not. */
import { test } from '@playwright/test'
test('from asking to moving', async ({ page }) => {
  test.setTimeout(240_000)
  await page.goto('/harness/twin?rate=24&gang=0')
  await page.waitForFunction(() => { const v = Array.from(document.querySelectorAll('video')); return v.length >= 2 && v.every((x) => x.readyState >= 3 && !x.seeking) })
  await page.mouse.click(5, 5)
  const out = await page.evaluate(async () => {
    const v = Array.from(document.querySelectorAll<HTMLVideoElement>('[data-stage] video:not([data-spare])'))[1]
    v.muted = false
    const frame = () => new Promise<number>((r) => requestAnimationFrame(r))
    const res: Record<string, string[]> = {}
    for (let k = 0; k < 6; k++) for (const how of ['stopped', 'playing', 'muted', 'no seek'] as const) {
      v.muted = how === 'muted'
      v.currentTime = 4; await v.play().catch(() => {}); 
      const w = performance.now(); while (v.currentTime < 5 && performance.now() - w < 4000) await frame()
      const t0 = performance.now()
      let seeked = 0, drew = 0
      v.addEventListener('seeked', () => (seeked = performance.now()), { once: true })
      if (how !== 'playing') v.pause()
      if (how !== 'no seek') v.currentTime = 0.8365
      if (how === 'stopped' || how === 'muted') { while (v.seeking || v.readyState < 3) await frame(); void v.play() }
      if (how === 'no seek') void v.play()
      const from = how === 'no seek' ? v.currentTime : 0.8365
      v.requestVideoFrameCallback?.(function f(_n, m) { if (m.mediaTime > from + 0.02 && m.mediaTime < from + 1) drew = performance.now(); else v.requestVideoFrameCallback(f) })
      while ((v.seeking || v.currentTime <= from + 0.005 || v.currentTime > from + 2) && performance.now() - t0 < 4000) await frame()
      const moved = performance.now()
      await new Promise((r) => setTimeout(r, 300))
      ;(res[how] ??= []).push(`${seeked ? Math.round(seeked - t0) : '-'}/${Math.round(moved - t0)}/${drew ? Math.round(drew - t0) : '-'}`)
      v.pause()
    }
    return res
  })
  for (const [k, x] of Object.entries(out)) console.log(`LEAD ${k}: seeked/moving/drawn ${x.join(' ')}`)
})
