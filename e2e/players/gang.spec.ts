/**
 * Picture changes' two players, ganged and independent (fork), read off the
 * screen: every frame of the two test cuts shows which picture it is, so what
 * the two show can be held against each other, whatever their timecodes say.
 * The cuts, and what goes with what: fixtures/cuts/make.py.
 */
import { expect, test, type Page } from '@playwright/test'

const RATES = [
  { key: '23976', fps: 24000 / 1001 },
  { key: '24', fps: 24 },
  { key: '25', fps: 25 },
  { key: '2997', fps: 30000 / 1001 },
  { key: '5994', fps: 60000 / 1001 },
]
const OLD = 86400
const NEW = 90100
const run = (a: number, n: number) => Array.from({ length: n }, (_, i) => a + i)
const A = 1000, B = 2000, N = 3000, C = 100, R = 500, D = 700, X = 1500, Y = 1600, E = 2500
const CUT = {
  old: [...run(A, 80), ...run(B, 70), ...run(C, 100), ...run(R, 40), ...run(D, 120), ...run(X, 30), ...run(E, 100)],
  new: [...run(A, 72), ...run(B, 70), ...run(N, 48), ...run(C, 100), ...run(D, 120), ...run(Y, 50), ...run(E, 100)],
}
type Side = 'old' | 'new'

/** The picture the other cut shows with frame `f` of `by`: the same one, or
 *  the last that was; a replaced shot's own beside it. Written from the cuts,
 *  not from the code tested. */
function goesWith(by: Side, f: number): { picture: number; note: string } {
  const it = by === 'new' ? 'old' : 'new'
  const p = CUT[by][f]
  const [mine, theirs] = by === 'new' ? [Y, X] : [X, Y]
  const lengthOf = { [X]: 30, [Y]: 50 } as Record<number, number>
  if (p >= mine && p < mine + lengthOf[mine]) {
    const i = p - mine
    return i < lengthOf[theirs] ? { picture: theirs + i, note: 'Replaced, no matching picture' } : { picture: theirs + lengthOf[theirs] - 1, note: 'No matching picture' }
  }
  if (CUT[it].includes(p)) return { picture: p, note: '' }
  let k = f
  while (k >= 0 && !CUT[it].includes(CUT[by][k])) k--
  return { picture: CUT[by][k], note: 'No matching picture' }
}

interface Row {
  clocks: Record<Side,number>
  offSpeed: boolean
  at: number
  old: number
  new: number
  /** A still is over it. */
  held: { old: boolean; new: boolean }
  note: { old: string; new: string }
}

async function open(page: Page, rate: string, gang = true) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${process.env.WORKSPACE_PREFIX ?? ''}/harness/twin?rate=${rate}${gang ? '' : '&gang=0'}`)
  await page.waitForFunction(() => {
    const v = Array.from(document.querySelectorAll('video'))
    return v.length === 2 && v.every((x) => x.readyState >= 3 && !x.seeking)
  })
  await page.evaluate(() => {
    const w = window as unknown as { __rows: Row[]; __read: () => Row; __watch: (on: boolean) => void }
    const c = document.createElement('canvas')
    c.width = 384
    c.height = 64
    const g = c.getContext('2d', { willReadFrequently: true })!
    const number = (pic: HTMLVideoElement | HTMLCanvasElement) => {
      g.drawImage(pic, 0, 0, 384, 64)
      const px = g.getImageData(0, 32, 384, 1).data
      let n = 0
      for (let b = 0; b < 12; b++) if (px[(b * 32 + 16) * 4] > 128) n |= 1 << b
      return n
    }
    w.__read = () => {
      const side = (i: number) => {
        const stage = document.querySelectorAll('[data-stage]')[i]
        const still = stage.querySelector<HTMLCanvasElement>('[data-still]')!
        const held = still.style.visibility === 'visible'
        const v = stage.querySelector('video')!
        return { clock:v.currentTime, offSpeed:!v.muted && !v.paused && Math.abs(v.playbackRate-1)>.0001, n: number(held ? still : v), held, note: stage.querySelector('[role=status]')?.textContent ?? '' }
      }
      const [o, n] = [side(0), side(1)]
      return { clocks:{old:o.clock,new:n.clock}, offSpeed:o.offSpeed||n.offSpeed, at: performance.now(), old: o.n, new: n.n, held: { old: o.held, new: n.held }, note: { old: o.note, new: n.note } }
    }
    let on = false
    w.__rows = []
    const look = () => {
      if (!on) return
      w.__rows.push(w.__read())
      requestAnimationFrame(look)
    }
    w.__watch = (x) => {
      if (x && !on) {
        w.__rows = []
        requestAnimationFrame(look)
      }
      on = x
    }
  })
  return errors
}

const watch = (page: Page, on: boolean) => page.evaluate((x) => (window as unknown as { __watch: (on: boolean) => void }).__watch(x), on)
const rows = (page: Page) => page.evaluate(() => (window as unknown as { __rows: Row[] }).__rows)
const read = (page: Page) => page.evaluate(() => (window as unknown as { __read: () => Row }).__read())
const scrub = async (page: Page, by: Side, f: number) => {
  await page.evaluate(
    ([w, rec]) => {
      const t = (window as unknown as { __twin: () => { scrub: (o: number | null, n: number | null, by: string) => void; scrubEnd: () => void } }).__twin()
      t.scrub(w === 'old' ? (rec as number) : null, w === 'new' ? (rec as number) : null, w as string)
      t.scrubEnd()
    },
    [by, f + (by === 'old' ? OLD : NEW)] as const,
  )
  await still(page)
}
/** Both stopped, landed, and no still over either, for eight refreshes running:
 *  counted in refreshes, as the player does, so a slow machine isn't read while
 *  it's still settling. */
const still = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done, fail) => {
        const end = performance.now() + 20_000
        let n = 0
        const look = () => {
          const there =
            Array.from(document.querySelectorAll('video')).every((v) => v.paused && !v.seeking) &&
            Array.from(document.querySelectorAll<HTMLElement>('[data-still]')).every((c) => c.style.visibility !== 'visible')
          n = there ? n + 1 : 0
          if (n >= 8) return done()
          if (performance.now() > end) return fail(new Error('never came to rest'))
          requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }),
  )
const until = (page: Page, by: Side, f: number, fps: number) =>
  page.waitForFunction(([i, t]) => document.querySelectorAll('video')[i].currentTime >= t, [by === 'old' ? 0 : 1, f / fps] as const, { timeout: 40_000 })

/** What was seen, against the map. Playing, a refresh counts as together within
 *  a frame, or a thirtieth of a second at 59.94 (a frame there is one refresh). */
function judge(seen: Row[], by: Side, fps = 24) {
  const it: Side = by === 'new' ? 'old' : 'new'
  // Every picture the other cut may show, in the order it comes to them.
  const order: number[] = []
  CUT[by].forEach((_, f) => {
    const p = goesWith(by, f).picture
    if (order[order.length - 1] !== p) order.push(p)
  })
  const wrong: string[] = []
  const apart: number[] = []
  let was = -1
  const say = (what: string, k: number) => {
    // What led up to it, for whoever reads the log.
    const near = seen.slice(Math.max(0, k - 5), k + 4).map((x) => `${Math.round(x.at)} ${x[by]}/${x[it]}${x.held[it] ? '*' : ''}`)
    if (wrong.length < 12) wrong.push(`${what} [${near.join(' ')}]`)
  }
  for (const [k, r] of seen.entries()) {
    const f = CUT[by].indexOf(r[by])
    if (f < 0) {
      say(`${by} showed ${r[by]}`, k)
      continue
    }
    const i = order.indexOf(r[it])
    if (i < 0) {
      if (seen[k - 1]?.[it] !== r[it]) say(`with ${r[by]}: ${it} showed ${r[it]}, a picture that goes with nothing`, k)
    } else {
      // A still one frame short of the last: it wasn't drawn in time to be taken.
      // Where the page itself had stood still just before, short by as long.
      const gap = Math.max(0, ...seen.slice(Math.max(1, k - 3), k + 1).map((x, y) => x.at - seen[Math.max(1, k - 3) + y - 1].at))
      const short = r.held[it] ? 1 + (gap > 80 ? Math.ceil(((gap + 120) / 1000) * fps) : 0) : 0
      if (i < was - short) say(`with ${r[by]}: ${it} went back to ${r[it]}`, k)
      was = i
    }
    if (!r.held[it]) apart.push(Math.abs(i - order.indexOf(goesWith(by, f).picture)))
  }
  const near = apart.filter((x) => x <= Math.max(1, Math.round(fps / 30))).length / (apart.length || 1)
  return { wrong, near, held: seen.filter((r) => r.held[it]).length / (seen.length || 1) }
}

const exact = async (page: Page, by: Side, what: string) => {
  const r = await read(page)
  const f = CUT[by].indexOf(r[by])
  const want = goesWith(by, f)
  const it: Side = by === 'new' ? 'old' : 'new'
  expect({ what, picture: r[it], note: r.note[it] }, `${what}: ${by} is on ${r[by]}`).toEqual({ what, ...want })
}

for (const { key, fps } of RATES) {
  test(`${key}: ganged, both cuts show the same picture all the way through`, async ({ page, browserName }) => {
    test.setTimeout(120_000)
    const errors = await open(page, key)
    await exact(page, 'new', 'as it opens')
    await watch(page, true)
    await page.keyboard.press(' ')
    await until(page, 'new', 545, fps)
    await page.keyboard.press(' ')
    await watch(page, false)
    const samples = await rows(page)
    const got = judge(samples, 'new', fps)
    const gaps = samples.flatMap(r=>{
      const f=Math.floor(r.clocks.new*fps)
      if(r.held.old||r.held.new||f<0||f>=CUT.new.length)return []
      const match=goesWith('new',f)
      if(match.note)return []
      return [Math.abs((r.clocks.old-r.clocks.new)*fps-(CUT.old.indexOf(match.picture)-f))]
    })
    const dropped=await page.locator('video').evaluateAll(vs=>vs.map(v=>(v as HTMLVideoElement).getVideoPlaybackQuality?.().droppedVideoFrames??null))
    console.log('Dropped frames (old/new)',dropped,'peak matched clock gap (frames)',Math.max(0,...gaps).toFixed(2))
    console.log(`${browserName} ${key}: within a frame ${(got.near * 100).toFixed(1)}% of refreshes, a still up ${(got.held * 100).toFixed(1)}%`)
    expect(got.wrong).toEqual([])
    expect(got.near).toBeGreaterThan(0.8)
    await still(page)
    await exact(page, 'new', 'stopped')
    expect(errors).toEqual([])
  })

  test(`${key}: stopped anywhere, and stepped across every edit, both are on frames that go together`, async ({ page }) => {
    test.setTimeout(120_000)
    await open(page, key)
    for (const f of [60, 71, 72, 141, 142, 160, 189, 190, 289, 290, 409, 410, 439, 440, 459, 460, 500]) {
      await scrub(page, 'new', f)
      expect((await read(page)).new).toBe(CUT.new[f])
      await exact(page, 'new', `new ${f}`)
    }
    for (const f of [71, 72, 79, 80, 249, 250, 289, 290, 409, 410, 439, 440]) {
      await scrub(page, 'old', f)
      expect((await read(page)).old).toBe(CUT.old[f])
      await exact(page, 'old', `old ${f}`)
    }
    await scrub(page, 'new', 68)
    for (let i = 1; i <= 8; i++) {
      await page.keyboard.press('ArrowRight')
      await still(page)
      expect((await read(page)).new).toBe(CUT.new[68 + i])
      await exact(page, 'new', `step ${i}`)
    }
    // Held down: however fast they come, every one counts and both land.
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft')
    await still(page)
    expect((await read(page)).new).toBe(CUT.new[64])
    await exact(page, 'new', 'stepped back fast')
  })
}

test('played and paused over and over, both stop on the same picture every time', async ({ page }) => {
  await open(page, '24')
  await scrub(page, 'new', 40)
  for (let i = 0; i < 9; i++) {
    await page.keyboard.press(' ')
    await page.waitForTimeout(350 + i * 90)
    await page.keyboard.press(' ')
    await still(page)
    await exact(page, 'new', `stop ${i + 1}`)
  }
})

test('a removed shot: its own cut leads, the other holds and says there is nothing to match', async ({ page }) => {
  await open(page, '24')
  await scrub(page, 'old', 235)
  await scrub(page, 'old', 262)
  await exact(page, 'old', 'in the removed shot')
  await watch(page, true)
  await page.keyboard.press(' ')
  await until(page, 'old', 330, 24)
  await page.keyboard.press(' ')
  await watch(page, false)
  expect(judge(await rows(page), 'old').wrong).toEqual([])
  await still(page)
  await exact(page, 'old', 'after it')
})

test('J and L move both, and both stop together', async ({ page }) => {
  await open(page, '24')
  await scrub(page, 'new', 200)
  await page.keyboard.press('j')
  await page.waitForTimeout(1800)
  await page.keyboard.press('k')
  await still(page)
  expect(CUT.new.indexOf((await read(page)).new)).toBeLessThan(195)
  await exact(page, 'new', 'after J')
  await watch(page, true)
  await page.keyboard.press('l')
  await page.waitForTimeout(600)
  await page.keyboard.press('l')
  await page.waitForTimeout(2500)
  await page.keyboard.press('k')
  await watch(page, false)
  expect(judge(await rows(page), 'new').wrong).toEqual([])
  await still(page)
  await exact(page, 'new', 'after L twice')
})

test('looped, both go round together; Old then new plays one after the other', async ({ page }) => {
  await open(page, '24')
  const range = (a: number, b: number, c: number, d: number) =>
    page.evaluate(
      ([o, p, n, q]) => (window as unknown as { __twin: () => { mark: (r: unknown) => void } }).__twin().mark({ old: { in: o, out: p }, new: { in: n, out: q } }),
      [OLD + a, OLD + b, NEW + c, NEW + d],
    )
  await range(60, 100, 60, 92)
  // Marking a range leaves both playheads alone. Start playback at In.
  await scrub(page, 'new', 60)
  await still(page)
  await exact(page, 'new', 'marked')
  await page.keyboard.press('\\')
  await watch(page, true)
  await page.keyboard.press(' ')
  await page.waitForTimeout(6000)
  await page.keyboard.press(' ')
  await watch(page, false)
  const seen = await rows(page)
  const at = seen.map((r) => CUT.new.indexOf(r.new))
  // Round at least twice, inside the stretch, and nothing seen but its pictures.
  // A stale partner can be inside the right range but still at the end
  // of the previous round. Check the two visible pictures together.
  const restarts = at.flatMap((f, i) => i > 0 && f < at[i - 1] - 10 ? [i] : [])
  expect(restarts.length).toBeGreaterThanOrEqual(2)
  for (const i of restarts) {
    expect(at[i]).toBe(60)
    expect(seen[i].old).toBe(goesWith('new', 60).picture)
  }
  expect(Math.min(...at)).toBe(60)
  expect(Math.max(...at)).toBeLessThanOrEqual(98)
  const may = new Set(at.flatMap((f) => [f - 1, f, f + 1]).map((f) => goesWith('new', f).picture))
  expect(seen.filter((r) => !may.has(r.old)).map((r) => `${r.new}/${r.old}`)).toEqual([])
  await still(page)
  await exact(page, 'new', 'stopped')
  await page.keyboard.press('\\')
  await watch(page, true)
  await page.keyboard.press('6')
  await page.waitForTimeout(6500)
  await watch(page, false)
  const one = await rows(page)
  // The old cut's stretch first with the new one still, then the new one's.
  const moved = (side: Side) => one.findIndex((r, i) => i > 20 && r[side] !== one[i - 1][side])
  // To its end, or as near as this machine draws.
  expect(Math.max(...one.map((r) => CUT.old.indexOf(r.old)))).toBeGreaterThanOrEqual(94)
  expect(Math.max(...one.map((r) => CUT.new.indexOf(r.new)))).toBeGreaterThanOrEqual(86)
  expect(moved('old')).toBeLessThan(moved('new'))
  await page.waitForFunction(() => Array.from(document.querySelectorAll('video')).every((v) => v.paused))
})

for (const slow of ['old', 'new'] as const) {
  test(`the ${slow} cut has to load: the other waits, and they go on together`, async ({ page }) => {
    await page.route(new RegExp(`cuts/${slow}24/seg_0[4-9]`), async (route) => {
      await new Promise((r) => setTimeout(r, 2500))
      await route.continue()
    })
    await open(page, '24')
    await page.waitForTimeout(500)
    await scrub(page, 'new', 292)
    await watch(page, true)
    await page.keyboard.press(' ')
    await until(page, 'new', 400, 24)
    await page.keyboard.press(' ')
    await watch(page, false)
    const got = judge(await rows(page), 'new')
    expect(got.wrong).toEqual([])
    await still(page)
    await exact(page, 'new', 'stopped')
  })
}

test('the old cut runs dry, with nothing left to copy: its last picture stays up, never black', async ({ page }) => {
  await page.route(/cuts\/old24\/seg_0[4-9]/, async (route) => {
    await new Promise((r) => setTimeout(r, 2500))
    await route.continue()
  })
  await open(page, '24')
  // The loader nudges a player that has run out: it's then on its way to a
  // place it has nothing for, its last picture still on screen but not to be
  // copied. Here it's so from a moment after it runs out until there's more.
  await page.evaluate(() => {
    const v = document.querySelector('video')!
    const real = (name: 'readyState' | 'seeking') => Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, name)!.get!
    const [state, seeking] = [real('readyState'), real('seeking')]
    let since = 0
    const dry = () => {
      if (state.call(v) >= 3 || v.paused) since = 0
      else since ||= performance.now()
      return since > 0 && performance.now() - since > 50
    }
    Object.defineProperty(v, 'readyState', { get: () => (dry() ? 1 : state.call(v)) })
    Object.defineProperty(v, 'seeking', { get: () => dry() || seeking.call(v) })
  })
  await scrub(page, 'new', 292)
  await watch(page, true)
  await page.keyboard.press(' ')
  await until(page, 'new', 400, 24)
  await page.keyboard.press(' ')
  await watch(page, false)
  const seen = await rows(page)
  expect(seen.filter((r) => r.old === 0).length).toBe(0)
  expect(judge(seen, 'new').wrong).toEqual([])
})

test('independent: only the picture last clicked moves; ganged again, the other comes to it', async ({ page }) => {
  await open(page, '24', false)
  const videos = page.locator('video')
  const paused = () => page.evaluate(() => Array.from(document.querySelectorAll('video')).map((v) => v.paused))
  // Selected first; clicked again, it plays.
  await videos.nth(0).click()
  await expect(page.locator('[data-selected=true]')).toHaveCount(1)
  expect(await paused()).toEqual([true, true])
  await page.keyboard.press(' ')
  await until(page, 'old', 30, 24)
  expect(await paused()).toEqual([false, true])
  await videos.nth(1).click()
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(400)
  expect((await read(page)).new).toBe(CUT.new[5])
  expect(await paused()).toEqual([false, true])
  await videos.nth(0).click()
  await page.keyboard.press('k')
  await still(page)
  expect((await read(page)).new).toBe(CUT.new[5])
  await page.evaluate(() => (window as unknown as { __twinGang: (on: boolean) => void }).__twinGang(true))
  await page.waitForTimeout(100)
  await still(page)
  await exact(page, 'old', 'ganged again')
})

test('Gang loops keep one audible side when switching sound across a trim', async ({ page }) => {
  const errors = await open(page, '24')
  await page.evaluate(([old, next]) => {
    const player = (window as unknown as { __twin: () => { mark: (r: unknown) => void } }).__twin()
    player.mark({ old: { in: old + 60, out: old + 100 }, new: { in: next + 60, out: next + 92 } })
  }, [OLD, NEW])
  await scrub(page, 'new', 60)
  await page.keyboard.press('\\')
  await watch(page, true)
  await page.keyboard.press(' ')
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(745)
    await page.getByRole('button', { name: 'Muted', exact: true }).click()
    await expect.poll(() => page.locator('video').evaluateAll(videos =>
      videos.map(video => (video as HTMLVideoElement).muted)
    )).toEqual([i % 2 !== 0, i % 2 === 0])
  }
  await watch(page, false)
  const seen = await rows(page)
  expect(seen.filter(r=>r.offSpeed)).toEqual([])
  const indices = seen.map(r => CUT.new.indexOf(r.new))
  const turns = seen.filter((_, i) => i > 0 && indices[i - 1] - indices[i] > 10)
  expect(turns.length).toBeGreaterThanOrEqual(2)
  for (const turn of turns) {
    expect(turn.old).toBe(CUT.old[60])
    expect(turn.new).toBe(CUT.new[60])
  }
  expect(errors).toEqual([])
})

test('Gang keeps the audible cut at speed through repeated switches and edits', async ({ page }) => {
  const errors = await open(page, '24')
  await watch(page, true)
  await page.keyboard.press(' ')
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(750)
    await page.getByRole('button', { name: 'Muted', exact: true }).click()
  }
  await watch(page, false)
  await page.keyboard.press(' ')
  const samples = await rows(page)
  expect(samples.length).toBeGreaterThan(12)
  expect(samples.filter(r => r.offSpeed)).toEqual([])
  const got = judge(samples, 'new')
  console.log('Sound switches', {withinOneFrame: got.near, held: got.held})
  expect(got.wrong).toEqual([])
  expect(got.near).toBeGreaterThan(0.8)
  expect(errors).toEqual([])
})

test('Space immediately after a playbar jump or fast drag starts the final pair', async ({ page }) => {
  const errors = await open(page, '24')
  const bar = page.locator('[data-bar-span]').last()
  await expect(bar).toBeVisible()
  for (const path of [[300], [110, 305, 35]]) {
    const box = (await bar.boundingBox())!
    const x = (frame: number) => box.x + box.width * (frame + 0.5) / CUT.new.length
    const y = box.y + box.height / 2
    await page.mouse.move(x(path[0]), y)
    await page.mouse.down()
    for (const frame of path.slice(1)) await page.mouse.move(x(frame), y)
    await page.mouse.up()
    await page.keyboard.press('Space')
    const target = path[path.length - 1]
    // Both cuts have the same source frames here. Read their pictures, not
    // currentTime, which can move before WebKit actually paints the change.
    await expect.poll(async () => {
      const row = await read(page)
      const frame = CUT.new.indexOf(row.new)
      return frame > target + 2 && frame < target + 35 && Math.abs(row.old - row.new) <= 1 &&
        !row.held.old && !row.held.new
    }, { timeout: 10000, intervals: [50] }).toBe(true)
    await page.keyboard.press('Space')
    await still(page)
    await exact(page, 'new', 'stopped after a playbar jump')
  }
  expect(errors).toEqual([])
})
