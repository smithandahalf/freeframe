/**
 * Codex's report of 27 December: VFX opened directly, on hls.js; paused, one
 * seek 450 ms after the first picture; the timecode is right and the picture is
 * another. A fresh window each time. What the element holds, what's on screen,
 * and the events in between. (An experiment, not for main.)
 */
import { test, type Page } from '@playwright/test'
import { makeWorld, review, serveApi } from './workspace-world'

const FPS = 24000 / 1001
const VIDEO = '[data-workspace-slot] [data-stage] video'
const bits = `(px, at) => { let n = 0; for (let b = 0; b < 12; b++) if (px[at(b) * 4] > 128) n |= 1 << b; return n }`
const element = (page: Page) => page.evaluate(([sel, f]) => {
  const v = document.querySelector<HTMLVideoElement>(sel)!
  const c = document.createElement('canvas')
  c.width = 384; c.height = 64
  const g = c.getContext('2d')!
  g.drawImage(v, 0, 0, 384, 64)
  return (0, eval)(f)(g.getImageData(0, 32, 384, 1).data, (b: number) => b * 32 + 16) as number
}, [VIDEO, bits] as const)
async function screen(page: Page) {
  const png = (await page.locator('[data-workspace-slot] [data-stage]').screenshot()).toString('base64')
  return page.evaluate(async ([b64, f]) => {
    const img = new Image()
    img.src = `data:image/png;base64,${b64}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = 384; c.height = 216
    const g = c.getContext('2d')!
    g.drawImage(img, 0, 0, 384, 216)
    const ratio = img.width / img.height
    const w = ratio > 6 ? (384 * 6) / ratio : 384
    return (0, eval)(f)(g.getImageData(0, 108, 384, 1).data, (b: number) => Math.floor((384 - w) / 2 + ((b + 0.5) * w) / 12)) as number
  }, [png, bits] as const)
}

const CODE = process.env.CODE ?? ''
// Frames 10 and 13 are where 450 ms of play gets to: so also played first, and
// paused and sought at once, a refresh apart, or a tenth of a second.
for (const [tab, engineWanted] of [['vfx', ''], ['cue-sheet', '']] as const)
 for (const [how, gap] of [['paused', -1], ['played, at once', 0], ['played, 16 ms', 16], ['played, 100 ms', 100], ['played, at once, slow film', 0]] as const)
  test(`${tab}: a fresh window, ${how}, one seek`, async ({ browser, browserName }) => {
    test.setTimeout(600_000)
    void engineWanted
    let bad = 0, late = 0, n = 0
    for (const wait of [450, 700])
      for (const f of [60, 120, 47, 144, 95, 200, 60, 143]) {
        const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
        const page = await ctx.newPage()
        await serveApi(page, makeWorld())
        if (how.endsWith('slow film')) await page.route(/frames[1-4]\.m4s/, async (r) => { await new Promise((x) => setTimeout(x, 700)); await r.continue() })
        await page.goto(`${review('')}/${tab}`)
        await page.waitForFunction((s) => (document.querySelector<HTMLVideoElement>(s)?.readyState ?? 0) >= 2, VIDEO, { timeout: 40_000 })
        if (gap < 0) await page.waitForTimeout(wait)
        else await page.locator(VIDEO).evaluate(async (v: HTMLVideoElement) => { v.muted = true; await v.play() }).then(() => page.waitForTimeout(wait))
        const t = (f + 0.5) / FPS
        const events = await page.evaluate(async ([sel, t, gap]) => {
          const v = document.querySelector<HTMLVideoElement>(sel as string)!
          const t0 = performance.now(), log: string[] = [v.dataset.engine ?? '?']
          const has = () => { const b = v.buffered, x: string[] = []; for (let i = 0; i < b.length; i++) x.push(`${b.start(i).toFixed(2)}-${b.end(i).toFixed(2)}`); return x.join(',') }
          const own = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!.get!
          const say = (e: Event) => log.push(`${Math.round(performance.now() - t0)} ${e.type}@${(own.call(v) as number).toFixed(4)}[${has()}]`)
          for (const e of ['seeking', 'seeked', 'progress', 'loadeddata', 'emptied', 'resize']) v.addEventListener(e, say)
          const w = v as unknown as { requestVideoFrameCallback: (f: (n: number, m: { mediaTime: number }) => void) => number }
          const cb = (_n: number, m: { mediaTime: number }) => { log.push(`${Math.round(performance.now() - t0)} drew ${m.mediaTime.toFixed(4)}`); w.requestVideoFrameCallback(cb) }
          w.requestVideoFrameCallback(cb)
          log.push(`at ${v.currentTime.toFixed(4)} ready ${v.readyState} [${has()}] ${v.videoWidth}x${v.videoHeight}`)
          if ((gap as number) >= 0) { v.pause(); if (gap) await new Promise((r) => setTimeout(r, gap as number)) }
          v.currentTime = t as number
          await new Promise((r) => setTimeout(r, 500))
          log.push(`500 at ${v.currentTime.toFixed(4)} ready ${v.readyState} ${v.videoWidth}x${v.videoHeight}`)
          return log.join(' ')
        }, [VIDEO, t, gap] as const)
        n++
        const [e1, s1] = [await element(page), await screen(page)]
        if (e1 !== f || s1 !== f) {
          late++
          await page.waitForTimeout(750)
          const [e2, s2] = [await element(page), await screen(page)]
          if (e2 !== f || s2 !== f) bad++
          const tries: string[] = []
          for (const [name, code] of [['repaint', "v.style.opacity='0.99'"], ['1.5 ms on', 'v.currentTime += 0.0015'], ['4 ms on', 'v.currentTime += 0.004'], ['12 ms on', 'v.currentTime += 0.012'], ['away and back', 'const t=v.currentTime; v.currentTime=t+0.1; return new Promise(r=>setTimeout(()=>{v.currentTime=t;setTimeout(r,200)},200))']] as const) {
            await page.evaluate(([s, c]) => new Function('v', c)(document.querySelector(s)), [VIDEO, code] as const)
            await page.waitForTimeout(300)
            const [e, s] = [await element(page), await screen(page)]
            tries.push(`${name} ${e}/${s}`)
            if (e === f && s === f) break
          }
          console.log(`STALE ${CODE} ${browserName} ${tab} ${how} +${wait} want ${f}: element ${e1} screen ${s1}; later ${e2}/${s2} | ${tries.join('; ')} | ${events}`)
        } else if (n < 3) console.log(`STALE ${CODE} (a right one) ${tab} +${wait} ${f} | ${events}`)
        await ctx.close()
      }
    console.log(`SEEKS ${CODE} ${browserName} workspace ${tab}, ${how}: ${late} of ${n} wrong at 0.5 s, ${bad} still wrong at 1.25 s`)
  })
