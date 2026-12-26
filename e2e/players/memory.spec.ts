/** Only on this branch: what leaving and coming back leaves in memory. */
import { execSync } from 'child_process'
import { expect, test } from '@playwright/test'

const sh = (c: string) => { try { return execSync(c, { maxBuffer: 1e8 }).toString() } catch (e) { return String((e as { stdout?: Buffer }).stdout ?? e) } }
const pids = () => sh("ps -axo pid=,command= | grep 'WebKit.WebContent' | grep -v grep | awk '{print $1}'").trim().split(/\s+/).filter(Boolean)
const mem = (p: string) => Number(/phys_footprint: (\d+)/.exec(sh(`sudo footprint -f bytes ${p} 2>&1`))?.[1] ?? /Footprint: (\d+)/i.exec(sh(`sudo footprint -f bytes ${p} 2>&1`))?.[1] ?? 0) / 1e6
const parts = (p: string) => sh(`sudo footprint ${p} 2>&1 | head -40`)

for (const [spares, fixed, rounds] of [[0, 1, 30], [3, 1, 30], [3, 0, 30], [0, 0, 30], [3, 1, 90]] as const)
  test(`${spares} further, ${fixed ? 'given back' : 'as it was'}, ${rounds}`, async ({ page }) => {
    test.setTimeout(600_000)
    if (!fixed)
      await page.addInitScript(() => {
        for (const k of ['width', 'height'] as const) {
          const d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, k)!
          Object.defineProperty(HTMLCanvasElement.prototype, k, { ...d, set(v) { if (v) d.set!.call(this, v) } })
        }
      })
    await page.goto(`/harness/twin?rate=24&quick=1&spares=${spares}`)
    const there = () => page.waitForFunction((n) => { const v = [...document.querySelectorAll('video')]; return v.length === 2 + n && v.every((x) => x.readyState >= 3) }, spares)
    const shown = (on: boolean) => page.evaluate((x) => (window as unknown as { __twinShown: (on: boolean) => void }).__twinShown(x), on)
    await there()
    const all = pids()
    const p = all.map((x) => [x, mem(x)] as const).sort((a, b) => b[1] - a[1])[0][0]
    const at: string[] = [`open ${mem(p).toFixed(0)}`]
    await shown(false)
    await page.waitForTimeout(3000)
    at.push(`left ${mem(p).toFixed(0)}`)
    console.log(parts(p))
    for (let k = 1; k <= rounds; k++) {
      await shown(true)
      if (k % 3 === 0) await page.waitForTimeout(80)
      else await there()
      if (k % 3 === 1) {
        await page.keyboard.press(' ')
        await page.waitForTimeout(1200)
      } else await page.waitForTimeout(700)
      await shown(false)
      await page.waitForTimeout(150)
      if (k % 10 === 0) at.push(`${k}: ${mem(p).toFixed(0)}`)
    }
    await page.waitForTimeout(20_000)
    at.push(`20 s after ${mem(p).toFixed(0)}`)
    console.log(parts(p))
    console.log(`MEMORY ${spares} further, ${fixed ? 'given back' : 'as it was'}: ${at.join(', ')} MB; ${all.length} processes`)
    expect(all.length).toBeGreaterThan(0)
  })
