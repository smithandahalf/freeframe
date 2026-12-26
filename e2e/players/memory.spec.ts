/** Only on this branch: the lab's Leaving test, with the memory each of Safari's processes has. */
import { execSync } from 'child_process'
import { test } from '@playwright/test'

const sh = (c: string) => { try { return execSync(c, { maxBuffer: 1e8 }).toString() } catch (e) { return String((e as { stdout?: Buffer }).stdout ?? e) } }
const now = () =>
  sh("ps -axo pid=,command= | grep 'com.apple.WebKit' | grep -v grep").trim().split('\n').map((l) => {
    const [, p, name] = /^\s*(\d+).*com\.apple\.WebKit\.(\w+)/.exec(l) ?? []
    return p ? `${name} ${(Number(/phys_footprint: ([\d.]+) MB/.exec(sh(`sudo footprint ${p} 2>&1`))?.[1] ?? 0)).toFixed(0)}` : ''
  }).filter(Boolean).join(', ')
for (const fixed of [1, 0])
  test(fixed ? 'given back' : 'as it was', async ({ page }) => {
    test.setTimeout(900_000)
    if (!fixed)
      await page.addInitScript(() => {
        for (const k of ['width', 'height'] as const) {
          const d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, k)!
          Object.defineProperty(HTMLCanvasElement.prototype, k, { ...d, set(v) { if (v) d.set!.call(this, v) } })
        }
      })
    await page.goto('/lab/twin')
    await page.getByRole('button', { name: 'Leaving', exact: true }).click()
    const state = () => page.locator('main > p').first().innerText()
    let last = ''
    for (let k = 0; k < 400; k++) {
      const s = await state()
      const step = s.replace(/\d of 30/, 'x of 30')
      if (step !== last) { last = step; console.log(`MEMORY ${fixed ? 'given back' : 'as it was'} | ${s} | ${now()}`) }
      if (/every one done/.test(s)) break
      await page.waitForTimeout(1500)
    }
    console.log(await page.locator('main').innerText())
  })
