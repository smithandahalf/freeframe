import { expect, test, type Page } from '@playwright/test'
import http from 'node:http'

/**
 * Investigation (preview branch only): what it costs to open a film again
 * each time a workspace is switched, against keeping the one player and
 * moving it to the new place on the page. Measured per engine: time until the
 * remembered frame is on screen, requests and bytes. Everything passes through
 * a counting proxy, because Safari's own player loads outside the page.
 */
const FRAME = 200

async function counting() {
  const seen = { requests: 0, bytes: 0, list: [] as string[] }
  const server = http.createServer((req, res) => {
    const media = /\/harness\/ladder\//.test(req.url ?? '')
    const up = http.request({ host: '127.0.0.1', port: 3000, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers)
      if (media) {
        seen.requests++
        seen.list.push((req.url ?? '').replace('/harness/ladder/r24/', ''))
        r.on('data', (c: Buffer) => (seen.bytes += c.length))
      }
      r.pipe(res)
    })
    up.on('error', () => res.destroy())
    req.pipe(up)
  })
  await new Promise<void>((r) => server.listen(3100, '127.0.0.1', r))
  return { seen, reset: () => { seen.requests = 0; seen.bytes = 0; seen.list = [] }, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r) }) }
}

/** ms until the video says it's on the frame, not seeking, with a picture. */
const untilThere = (page: Page) =>
  page.evaluate(
    ({ t }) =>
      new Promise<number>((resolve) => {
        const t0 = performance.now()
        const look = () => {
          const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')
          if (v && v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime - t) < 0.02) return resolve(performance.now() - t0)
          if (performance.now() - t0 > 15000) return resolve(-1)
          setTimeout(look, 4)
        }
        look()
      }),
    { t: (FRAME + 0.5) / 24 },
  )

for (const engine of ['current', 'previous', 'guarded']) {
  test(`switching workspaces, ${engine} engine: opening again against keeping the player`, async ({ page, browserName }) => {
    const net = await counting()
    try {
      await page.addInitScript((e) => {
        if (e !== 'current') localStorage.setItem('ff-playback-engine', e)
      }, engine)
      const rows: string[] = []
      const row = (what: string, ms: number) => rows.push(`${what.padEnd(26)} ${ms.toFixed(0).padStart(6)} ms  ${String(net.seen.requests).padStart(3)} requests  ${(net.seen.bytes / 1024).toFixed(0).padStart(6)} KB`)
      await page.goto(`http://localhost:3100/harness/playback?rate=24&start=${FRAME}`)
      row('cold, at a place', await untilThere(page))
      await page.waitForTimeout(1500)
      row('  settled', 0)
      for (let i = 1; i <= 4; i++) {
        net.reset()
        await page.evaluate(() => (window as unknown as { __pbMount: (on: boolean) => void }).__pbMount(false))
        await expect(page.locator('[data-testid="closed"]')).toHaveCount(1)
        await page.evaluate(() => (window as unknown as { __pbMount: (on: boolean) => void }).__pbMount(true))
        const ms = await untilThere(page)
        await page.waitForTimeout(1200)
        row(`opened again ${i}`, ms)
      }
      for (let i = 1; i <= 4; i++) {
        net.reset()
        const got = await page.evaluate(async () => {
          const v = document.querySelector<HTMLVideoElement>('[data-testid="video-0"]')!
          const before = v.currentTime
          const box = document.createElement('div')
          v.remove()
          await new Promise((r) => setTimeout(r, 50)) // the old workspace gone, the new one drawn
          document.body.appendChild(box)
          const t0 = performance.now()
          box.appendChild(v)
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          return { ms: performance.now() - t0, same: v.currentTime === before, ready: v.readyState, seeking: v.seeking }
        })
        await page.waitForTimeout(1200)
        row(`same player moved ${i}`, got.ms)
        rows.push(`    same time ${got.same}, has picture ${got.ready >= 2}, seeking ${got.seeking}`)
        const png = (await page.locator('[data-testid="video-0"]').screenshot()).toString('base64')
        const lit = await page.evaluate(async (b64) => {
          const img = new Image()
          img.src = `data:image/png;base64,${b64}`
          await img.decode()
          const c = document.createElement('canvas')
          c.width = 384
          c.height = 64
          const g = c.getContext('2d')!
          g.drawImage(img, 0, 0, 384, 64)
          const px = g.getImageData(0, 24, 384, 1).data
          let n = 0
          for (let b = 0; b < 12; b++) if (px[Math.floor(((b + 0.5) * 384) / 12) * 4] > 128) n |= 1 << b
          return n
        }, png)
        rows.push(`    frame on screen ${lit} (was ${FRAME})`)
      }
      console.log(`SWITCHING [${browserName}, ${engine}]\n  ${rows.join('\n  ')}`)
    } finally {
      await net.close()
    }
  })
}
