/**
 * The Cut List's double-click (fork, #389 / Codex): a true 24.000 fps
 * version and cut, the real Cut List page, real double-clicks on its rows.
 * Every frame the player presents is recorded from before the first click
 * on (requestVideoFrameCallback, read from the picture), so the test sees
 * the first frame presented, not just where it settles: the shot must start
 * on its first frame (the frame I lands on), never show the previous shot,
 * play through, and rest on its own last frame without showing the next.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { A, CUTS24, makeWorld, review, serveApi } from './world'
import { frameOf, mainVideo } from './frames'

async function openCutList(page: Page) {
  const w = makeWorld({ true24: true })
  await serveApi(page, w)
  await page.goto(review('?version=v3'))
  await page.getByRole('button', { name: 'Tools' }).click()
  await page.getByRole('menuitem', { name: /^Cut List/ }).click()
  await expect(page).toHaveURL(new RegExp(`/assets/${A}/sync`))
  const ws = await mainVideo(page)
  await expect
    .poll(() => ws.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && Number.isFinite(v.duration)), { timeout: 30_000 })
    .toBe(true)
  return ws
}

/** Starts recording every frame presented on `ws` (and its events). */
async function record(ws: Locator) {
  await ws.evaluate((v: HTMLVideoElement) => {
    type VF = HTMLVideoElement & { requestVideoFrameCallback: (cb: () => void) => number }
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
    const w = window as unknown as { __rec: { frames: number[]; events: string[]; before: number; on: boolean } }
    w.__rec = { frames: [], events: [], before: read(), on: true }
    const t0 = performance.now()
    const onFrame = () => {
      if (!w.__rec.on) return
      w.__rec.frames.push(read())
      ;(v as VF).requestVideoFrameCallback(onFrame)
    }
    ;(v as VF).requestVideoFrameCallback(onFrame)
    for (const k of ['seeking', 'seeked', 'play', 'pause']) {
      v.addEventListener(k, () => w.__rec.on && w.__rec.events.push(`${(performance.now() - t0).toFixed(0)} ${k} ${v.currentTime.toFixed(4)}`))
    }
  })
}

/** Waits until the player has paused and stayed put, then stops recording. */
async function stopped(page: Page, ws: Locator) {
  await expect
    .poll(
      () =>
        ws.evaluate(
          (v: HTMLVideoElement) =>
            new Promise<boolean>((r) => {
              if (!v.paused || v.seeking) return r(false)
              setTimeout(() => r(v.paused && !v.seeking), 400)
            }),
        ),
      { timeout: 20_000 },
    )
    .toBe(true)
  return page.evaluate(() => {
    const w = window as unknown as { __rec: { frames: number[]; events: string[]; before: number; on: boolean } }
    w.__rec.on = false
    return w.__rec
  })
}

function check(rec: { frames: number[]; events: string[]; before: number }, a: number, b: number, rest: number, label: string, wrong: string[], playing = false) {
  // Frames presented after the first click. The picture before the click
  // can be presented again until the first new frame; nothing else outside
  // the shot may be.
  let i = 0
  while (i < rec.frames.length && rec.frames[i] === rec.before) i++
  // While playing, the playback the click interrupts can present its next
  // frame before the jump lands: named, not counted as the shot's.
  const carried: number[] = []
  while (playing && i < rec.frames.length && rec.frames[i] > rec.before && rec.frames[i] <= rec.before + 2 && (rec.frames[i] < a || rec.frames[i] >= b)) carried.push(rec.frames[i++])
  const after = rec.frames.slice(i)
  const runs = after.filter((f, k) => k === 0 || f !== after[k - 1])
  const outside = runs.filter((f) => f < a || f >= b)
  const n0 = wrong.length
  if (runs[0] !== a && !(runs.length === 0 && rec.before === a)) wrong.push(`${label}: first frame presented ${runs[0]}, want ${a}`)
  if (outside.length) wrong.push(`${label}: presented frames outside ${a}-${b - 1}: ${outside.join(',')}`)
  if (rest !== b - 1) wrong.push(`${label}: rests on ${rest}, want ${b - 1}`)
  const line = `${label}: before ${rec.before}${carried.length ? ` (playback carried on to ${carried.join(',')} before the jump)` : ''}, then ${runs.slice(0, 4).join(',')}${runs.length > 7 ? ' … ' : ','}${runs.slice(-3).join(',')}, rests ${rest}`
  return wrong.length > n0 ? `${line}\n      frames ${rec.frames.join(',')}\n      events ${rec.events.join(' | ')}` : line
}

const shot = (i: number) => ({ a: CUTS24[i], b: CUTS24[i + 1] })

test('Cut List, true 24: a double-clicked row plays its shot exactly, paused, playing and switching', async ({ page, browserName }) => {
  const ws = await openCutList(page)
  const rows: string[] = []
  const wrong: string[] = []

  // Paused: shots across a segment boundary, starting just after one,
  // starting on one, a one-frame and a two-frame shot.
  for (const i of [8, 4, 5, 3, 2]) {
    const { a, b } = shot(i)
    await record(ws)
    await page.locator(`[data-cut-row="${i}"]`).dblclick()
    const rec = await stopped(page, ws)
    rows.push(check(rec, a, b, await frameOf(ws), `row ${i + 1} (${a}-${b - 1}), paused`, wrong))
  }

  // The same first frame as I: pick the row, press I.
  {
    const { a } = shot(8)
    await page.locator('[data-cut-row="1"]').click()
    await page.locator(`[data-cut-row="8"]`).click()
    await page.keyboard.press('i')
    await expect.poll(() => frameOf(ws)).toBe(a)
    rows.push(`I on row 9: ${await frameOf(ws)}`)
  }

  // Playing: start playback elsewhere, then double-click a row.
  {
    const { a, b } = shot(7)
    await page.locator('[data-cut-row="9"]').click()
    await ws.evaluate((v: HTMLVideoElement) => v.play())
    await page.waitForTimeout(300)
    await record(ws)
    await page.locator(`[data-cut-row="7"]`).dblclick()
    const rec = await stopped(page, ws)
    rows.push(check(rec, a, b, await frameOf(ws), `row 8 (${a}-${b - 1}), while playing`, wrong, true))
  }

  // Switching rapidly: three rows double-clicked in quick succession; only
  // the last plays, from its first frame.
  {
    const { a, b } = shot(4)
    await record(ws)
    await page.locator('[data-cut-row="8"]').dblclick()
    await page.locator('[data-cut-row="1"]').dblclick()
    await page.locator('[data-cut-row="4"]').dblclick()
    const rec = await stopped(page, ws)
    // Frames from the last double-click's shot on: the earlier shots may
    // have started; the last must start on its first frame and stay in it.
    const k = rec.frames.lastIndexOf(a)
    const tail = { ...rec, frames: k >= 0 ? rec.frames.slice(k) : rec.frames, before: -1 }
    rows.push(check(tail, a, b, await frameOf(ws), `rapid, last row 5 (${a}-${b - 1})`, wrong))
  }

  console.log(`CUTLIST [${browserName}]\n  ${rows.join('\n  ')}`)
  expect(wrong, rows.join('\n')).toEqual([])
})

/**
 * Cut List ↔ Opticals keep the place (fork, found on the Mac Studio): with
 * Safari's own HLS, Opticals opened at the start of the film instead of the
 * Cut List's frame, though the place was still remembered. Read from the
 * picture, several times over, since each switch builds a new player.
 */
test('Cut List ↔ Opticals: each opens on the frame the other was on', async ({ page, browserName }) => {
  let ws = await openCutList(page)
  const rows: string[] = []
  const wrong: string[] = []
  const state = (v: Locator) =>
    v.evaluate((e: HTMLVideoElement) => ({ t: e.currentTime, seeking: e.seeking, ready: e.readyState, net: e.networkState, engine: e.dataset.engine, videos: document.querySelectorAll('video').length }))
  for (const i of [8, 4, 6]) {
    await page.locator(`[data-cut-row="${i}"]`).click()
    await expect.poll(() => frameOf(ws)).toBe(CUTS24[i])
    for (const [tab, name] of [['Opticals', 'Opticals'], ['Cut list', 'Cut List']] as const) {
      await page.getByRole('tab', { name: tab }).click()
      await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true')
      ws = await mainVideo(page)
      const t0 = Date.now()
      let shown = -1
      while (Date.now() - t0 < 6000 && shown !== CUTS24[i]) shown = await frameOf(ws)
      const s = await state(ws)
      rows.push(`${name} from frame ${CUTS24[i]}: shows ${shown} after ${Date.now() - t0} ms  ${JSON.stringify(s)}`)
      if (shown !== CUTS24[i]) wrong.push(`${name}: shows ${shown}, want ${CUTS24[i]}`)
    }
  }
  console.log(`PLACE [${browserName}]\n  ${rows.join('\n  ')}`)
  expect(wrong, rows.join('\n')).toEqual([])
})
