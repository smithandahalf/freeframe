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
  await page.goto(`/harness/twin?rate=${rate}${gang ? '' : '&gang=0'}`)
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
        return { n: number(held ? still : stage.querySelector('video')!), held, note: stage.querySelector('[role=status]')?.textContent ?? '' }
      }
      const [o, n] = [side(0), side(1)]
      return { at: performance.now(), old: o.n, new: n.n, held: { old: o.held, new: n.held }, note: { old: o.note, new: n.note } }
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
    const got = judge(await rows(page), 'new', fps)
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

for (let k = 0; k < Number(process.env.TAKES ?? 20); k++) test(`take ${k}`, async ({ page }) => {
  await open(page, '24')
  await page.evaluate(
    ([o, p, n, q]) => (window as unknown as { __twin: () => { mark: (r: unknown) => void } }).__twin().mark({ old: { in: o, out: p }, new: { in: n, out: q } }),
    [OLD + 60, OLD + 100, NEW + 60, NEW + 92],
  )
  await still(page)
  await page.keyboard.press('\\')
  await watch(page, true)
  await page.keyboard.press(' ')
  await page.waitForTimeout(6000)
  await page.keyboard.press(' ')
  await watch(page, false)
  const seen = await rows(page)
  // The very pair, in itself: what goes with this picture or one either side.
  const ok = (r: Row) => {
    const f = CUT.new.indexOf(r.new)
    return [f - 1, f, f + 1].some((x) => CUT.new[x] !== undefined && goesWith('new', x).picture === r.old)
  }
  const at = seen.map((r) => CUT.new.indexOf(r.new))
  const may = new Set(at.flatMap((f) => [f - 1, f, f + 1]).map((f) => goesWith('new', f).picture))
  const wraps = at.flatMap((f, i) => (i > 0 && f < at[i - 1] - 10 ? [i] : []))
  const near = (i: number) => wraps.some((w) => Math.abs(seen[w].at - seen[i].at) < 250)
  const test1 = seen.filter((r) => !may.has(r.old)).map((r) => `${r.new}/${r.old}`)
  const bad = seen.flatMap((r, i) => (ok(r) ? [] : [i]))
  const gaps = seen.slice(1).map((r, i) => r.at - seen[i].at).sort((a, b) => a - b)
  console.log(`TAKE ${k} rounds ${wraps.length} refresh ${gaps[gaps.length >> 1].toFixed(0)}/${gaps[Math.floor(gaps.length * 0.99)].toFixed(0)} ms; test's ${test1.length ? 'FAIL ' + test1.join(' ') : 'ok'}; wrong pair at the round ${bad.filter(near).length}, elsewhere ${bad.filter((i) => !near(i)).length}`)
  const pairs: Record<string, number> = {}
  for (const i of bad) { const r = seen[i]; const k2 = `${near(i) ? 'R:' : ''}${r.new}${r.held.new ? 's' : ''}/${r.old}${r.held.old ? 's' : ''}`; pairs[k2] = (pairs[k2] ?? 0) + 1 }
  console.log(`   ${k} pairs ${Object.entries(pairs).map(([a, b]) => `${a}x${b}`).join(' ')}`)
  // At each round: from the last refresh before it to the first that moves on after.
  const rounds = wraps.map((i) => { let j = i; while (j < seen.length - 1 && at[j] <= 61) j++; let h = i; while (h > 0 && at[h - 1] === at[i - 1]) h--; return Math.round(seen[j].at - seen[h].at) })
  const heldBad = bad.filter((i) => seen[i].held.old && seen[i].held.new)
  console.log(`   ${k} rounds took ${rounds.join(' ')} ms; both held on a wrong pair ${heldBad.length}`)
  const show = new Set<number>()
  seen.forEach((r, i) => { if (!may.has(r.old)) for (let j = i - 5; j <= i + 5; j++) if (seen[j]) show.add(j) })
  for (const i of [...show].sort((a, b) => a - b)) { const r = seen[i]; console.log(`   ${k}: ${(r.at - seen[0].at).toFixed(0)} ms new ${r.new}${r.held.new ? ' still' : ''} old ${r.old}${r.held.old ? ' still' : ''}${may.has(r.old) ? '' : '  <<<'}`) }
})
