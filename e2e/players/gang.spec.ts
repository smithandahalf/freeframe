/**
 * Picture changes' two players, ganged and independent (fork), read off the
 * screen: every frame of the two test cuts shows which picture it is, so what
 * the two show can be held against each other, whatever their timecodes say.
 * The cuts, and what goes with what: fixtures/cuts/make.py.
 */
import { expect, test, type Page } from '@playwright/test'
import quick from '../../apps/web/app/harness/twin/quick.json'
import tiny from '../../apps/web/app/harness/twin/tiny.json'
import { coverage, linksFor, said, type Shot } from '../../apps/web/lib/twin-coverage'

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
  going: { old: boolean; new: boolean }
  /** The earlier cut's picture is a further player's. */
  spare: boolean
  note: { old: string; new: string }
}

/** The panes' own players: a cut that follows has more, under them. */
const OWN = 'video:not([data-spare])'

/** Every test again with players from the pool: TWIN_KEEP=spares or earlier
 *  (then the later cut's is carried too, as the workspace does). */
const KEEP = process.env.TWIN_KEEP ? `&keep=${process.env.TWIN_KEEP}${process.env.TWIN_KEEP === 'earlier' ? '&carried=1' : ''}` : ''

async function open(page: Page, rate: string, gang = true, more = '') {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`/harness/twin?rate=${rate}${gang ? '' : '&gang=0'}${more}${KEEP}`)
  await page.waitForFunction(() => {
    const v = Array.from(document.querySelectorAll('video'))
    return v.length >= 2 && v.every((x) => x.readyState >= 3 && !x.seeking)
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
        // Of several players, the one on top.
        const all = Array.from(stage.querySelectorAll('video'))
        const top = all.find((v) => v.style.zIndex !== '-1') ?? all[0]
        return { n: number(held ? still : top), held, going: !held && !top.paused, spare: top !== all[0], note: stage.querySelector('[role=status]')?.textContent ?? '' }
      }
      const [o, n] = [side(0), side(1)]
      return { at: performance.now(), old: o.n, new: n.n, held: { old: o.held, new: n.held }, going: { old: o.going, new: n.going }, spare: o.spare, note: { old: o.note, new: n.note } }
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
const until = (page: Page, by: Side, f: number, fps: number, timeout = 40_000) =>
  page.waitForFunction(([i, t, own]) => document.querySelectorAll<HTMLVideoElement>(own)[i].currentTime >= t, [by === 'old' ? 0 : 1, f / fps, OWN] as const, { timeout })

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
  // (Marking may leave both cuts where they are.)
  await scrub(page, 'new', 60)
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
  expect(at.filter((f, i) => i > 0 && f < at[i - 1] - 10).length).toBeGreaterThanOrEqual(2)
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
  const videos = page.locator(OWN)
  const paused = () => page.evaluate((own) => Array.from(document.querySelectorAll<HTMLVideoElement>(own)).map((v) => v.paused), OWN)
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

/** A quickly cut scene (fixtures/cuts/quick.py): shots of 8 to 70 frames, with
 *  cutaways put in, taken out and replaced. */
const pictures = (shots: Shot[]) => shots.flatMap(([first, n]) => run(first, n))
const Q = { old: pictures(quick.old as Shot[]), new: pictures(quick.new as Shot[]) }
const QLINKS = linksFor(quick.old as Shot[], quick.new as Shot[])

/** Seen moving, and going with nothing about where the leader is. Where the page
 *  itself had stood still for more than 80 ms just before, nothing on it could
 *  act: a picture may be out by as long as it stood (as in `judge`), and it's
 *  told. `slow`: Chrome on a virtual Mac without a graphics card, whose page
 *  stands for 0.1 to 0.2 s all the time. */
function astray(got: { at: number; lead: number; other: number; live: boolean }[], links: ReturnType<typeof linksFor>, fps: number, slow: boolean) {
  const stood = Math.max(...got.slice(1).map((g, i) => g.at - got[i].at))
  const goes = (g: { lead: number; other: number }, by: number, past: number) =>
    links.some((l) => g.lead >= l[0] - by && g.lead < l[1] + by && Math.abs(g.other - (g.lead - l[0] + l[2])) <= by && g.other >= l[2] - past && g.other < l[3] + past)
  const by = Math.max(2, Math.round(fps / 12))
  const wrong: string[] = []
  const during: string[] = []
  got.forEach((g, k) => {
    if (!g.live || g.lead < 0 || goes(g, by, 0)) return
    const gap = Math.max(0, ...got.slice(Math.max(1, k - 2), k + 1).map((x, y) => x.at - got[Math.max(1, k - 2) + y - 1].at))
    const more = Math.ceil(((slow ? stood : gap > 80 ? gap : 0) * fps) / 1000)
    const what = `${g.lead}/${g.other} after ${Math.round(gap)} ms`
    if (more && goes(g, by + more, more)) during.push(what)
    else wrong.push(what)
  })
  return { wrong, during }
}

for (const [key, fps] of [['24', 24], ['23976', 24000 / 1001], ['5994', 60000 / 1001]] as const) {
  test(`${key}: a quickly cut scene, with no further players and with three`, async ({ page, browserName }) => {
    test.setTimeout(300_000)
    const through = async (spares: number) => {
      await open(page, key, true, `&quick=1&spares=${spares}`)
      await page.waitForTimeout(700)
      await watch(page, true)
      const from = Date.now()
      await page.keyboard.press(' ')
      // With none, Safari's can't be there at an edit: both cuts wait at each,
      // which takes as long as it takes. With three it's played through.
      await until(page, 'new', Q.new.length - 6, fps, spares ? 40_000 : 150_000)
      const took = Date.now() - from
      await page.keyboard.press(' ')
      await watch(page, false)
      const all = await rows(page)
      const got = all.map((r) => ({ at: r.at, lead: Q.new.indexOf(r.new), other: Q.old.indexOf(r.old), live: r.going.old }))
      const c = coverage(got.slice(got.findIndex((g) => g.lead > 0)), QLINKS)
      const stood = Math.max(...got.slice(1).map((g, i) => g.at - got[i].at))
      // A machine that can't keep them in step goes on the plain way.
      const plain = spares > 0 && !all.slice(-Math.round(all.length / 4)).some((r) => r.spare)
      console.log(`${browserName} ${key}, ${spares} further: ${said(c)}; took ${(took / 1000).toFixed(1)} s; the page stood still ${Math.round(stood)} ms at most${plain ? '; it went on the plain way' : ''}`)
      const slow = browserName === 'chromium' && stood > 80
      const off = astray(got, QLINKS, fps, slow)
      if (off.during.length) console.log(`  as the page stood still: ${off.during.join(', ')}`)
      expect(off.wrong).toEqual([])
      await still(page)
      const r = await read(page)
      const m = QLINKS.find((l) => Q.new.indexOf(r.new) >= l[0] && Q.new.indexOf(r.new) < l[1])
      if (m) expect(Q.old.indexOf(r.old)).toBe(Q.new.indexOf(r.new) - m[0] + m[2])
      return { ...c, share: c.shown / c.matched, plain, slow, took }
    }
    const none = await through(0)
    const three = await through(3)
    if (three.plain || three.slow) return
    // On this very machine: better, with at least half of the shots missed now
    // seen (and hardly one missed where it can keep up).
    // (Or, where both cuts waited for each other instead, without that wait.)
    if (none.took > three.took + 1500) expect(three.took).toBeLessThan((Q.new.length / fps) * 1000 + 6000)
    else expect(three.share).toBeGreaterThan(none.share)
    expect(three.skipped.length).toBeLessThanOrEqual(Math.max(1, Math.floor(none.skipped.length / 2)))
  })
}

/** Shots of one to eight frames (fixtures/cuts/tiny.py). */
const T = { old: pictures(tiny.old as Shot[]), new: pictures(tiny.new as Shot[]) }
const TLINKS = linksFor(tiny.old as Shot[], tiny.new as Shot[])

for (const [key, fps] of [['24', 24], ['5994', 60000 / 1001]] as const) {
  test(`${key}: shots of one to eight frames: exact on every frame when stopped, and nothing wrong as they play`, async ({ page, browserName }) => {
    test.setTimeout(200_000)
    await open(page, key, true, '&tiny=1&spares=3')
    await page.waitForTimeout(700)
    // Every frame of the short ones, and one each side.
    const at = new Set<number>()
    for (const l of TLINKS) if (l[1] - l[0] <= 8) for (let f = l[0] - 1; f <= l[1]; f++) at.add(f)
    const wrong: string[] = []
    for (const f of [...at].sort((a, b) => a - b)) {
      await scrub(page, 'new', f)
      await still(page)
      const r = await read(page)
      const l = TLINKS.find((x) => f >= x[0] && f < x[1])
      const [n, o] = [T.new.indexOf(r.new), T.old.indexOf(r.old)]
      if (n !== f || (l && o !== f - l[0] + l[2])) wrong.push(`${f}: on ${n}, with ${o}, not ${l ? f - l[0] + l[2] : 'any'}`)
      if (!l && !r.note.old) wrong.push(`${f}: nothing goes with it, and it doesn't say so`)
    }
    expect(wrong).toEqual([])
    await scrub(page, 'new', 0)
    await still(page)
    await page.waitForTimeout(500)
    await watch(page, true)
    await page.keyboard.press(' ')
    await until(page, 'new', T.new.length - 6, fps)
    await page.keyboard.press(' ')
    await watch(page, false)
    const got = (await rows(page)).map((r) => ({ at: r.at, lead: T.new.indexOf(r.new), other: T.old.indexOf(r.old), live: r.going.old }))
    const stood = Math.max(...got.slice(1).map((g, i) => g.at - got[i].at))
    const slow = browserName === 'chromium' && stood > 80
    const off = astray(got, TLINKS, fps, slow)
    if (off.during.length) console.log(`  as the page stood still: ${off.during.join(', ')}`)
    expect(off.wrong).toEqual([])
    const seen = TLINKS.map((l) => `${l[1] - l[0]}${got.some((g) => g.live && g.lead >= l[0] && g.lead < l[1] && Math.abs(g.other - (g.lead - l[0] + l[2])) <= 1) ? '' : ' not'}`)
    console.log(`${browserName} ${key}: matching shots, frames, seen as it played: ${seen.join(', ')}`)
  })
}

test('taken off the page and put back over and over: every player lets go of its film', async ({ page, browserName }) => {
  test.skip(!!KEEP, 'kept players are looked at below')
  test.setTimeout(120_000)
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & { __made: { sources: MediaSource[]; videos: WeakRef<HTMLVideoElement>[]; pictures: WeakRef<HTMLCanvasElement>[]; asked: number } }
    w.__made = { sources: [], videos: [], pictures: [], asked: 0 }
    for (const name of ['MediaSource', 'ManagedMediaSource']) {
      const Base = w[name] as typeof MediaSource | undefined
      if (!Base) continue
      w[name] = class extends Base {
        constructor() {
          super()
          w.__made.sources.push(this)
        }
      }
    }
    const make = document.createElement.bind(document)
    document.createElement = ((tag: string, o?: ElementCreationOptions) => {
      const el = make(tag, o)
      if (tag === 'video') w.__made.videos.push(new WeakRef(el as HTMLVideoElement))
      if (tag === 'canvas') w.__made.pictures.push(new WeakRef(el as HTMLCanvasElement))
      return el
    }) as typeof document.createElement
    const ask = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.send = function (...a) {
      w.__made.asked++
      return ask.apply(this, a)
    }
  })
  await open(page, '24', true, '&quick=1&spares=3')
  const shown = (on: boolean) => page.evaluate((x) => (window as unknown as { __twinShown: (on: boolean) => void }).__twinShown(x), on)
  const now = () =>
    page.evaluate(() => {
      const m = (window as unknown as { __made: { sources: MediaSource[]; videos: WeakRef<HTMLVideoElement>[]; pictures: WeakRef<HTMLCanvasElement>[]; asked: number } }).__made
      const v = m.videos.map((x) => x.deref()).filter((x): x is HTMLVideoElement => !!x)
      return {
        open: m.sources.filter((s) => s.readyState !== 'closed').length,
        made: m.sources.length,
        going: v.filter((x) => !x.paused).length,
        holding: v.filter((x) => !!x.currentSrc && !!x.getAttribute('src')).length,
        kept: v.length,
        // Pictures' memory not given back: Safari's engine holds it long after.
        stills: m.pictures.map((x) => x.deref()).filter((c) => !!c && !c.isConnected && c.dataset.still !== undefined && c.width * c.height > 0).length,
        asked: m.asked,
      }
    })
  const five = await now()
  expect(five.open).toBe(5)
  for (let k = 0; k < 12; k++) {
    // Left while playing, stopped, as it had just started, and before it had loaded.
    if (k % 4 < 2) await page.waitForFunction(() => Array.from(document.querySelectorAll('video')).length === 5 && Array.from(document.querySelectorAll('video')).every((v) => v.readyState >= 3))
    if (k % 4 === 0) {
      await page.keyboard.press(' ')
      await page.waitForTimeout(1500)
    }
    if (k % 4 === 2) await page.waitForTimeout(60)
    await shown(false)
    await page.waitForFunction(() => !document.querySelector('video'))
    const left = await now()
    expect({ k, open: left.open, going: left.going, holding: left.holding, stills: left.stills }).toEqual({ k, open: 0, going: 0, holding: 0, stills: 0 })
    if (k === 0) {
      await page.waitForTimeout(1500)
      expect((await now()).asked).toBe(left.asked)
    }
    await shown(true)
    await page.waitForFunction(() => document.querySelectorAll('video').length === 5)
  }
  await page.waitForFunction(() => Array.from(document.querySelectorAll('video')).every((v) => v.readyState >= 3))
  expect((await now()).open).toBe(5)
  await shown(false)
  await page.waitForFunction(() => !document.querySelector('video'))
  if (browserName === 'chromium') {
    const c = await page.context().newCDPSession(page)
    for (let k = 0; k < 3; k++) {
      await c.send('HeapProfiler.collectGarbage')
      await page.waitForTimeout(200)
    }
  }
  const end = await now()
  console.log(`${browserName}: ${end.made} players made in all; left at the end: ${end.open} open, ${end.kept} elements not yet collected`)
  expect(end.open).toBe(0)
  if (browserName === 'chromium') expect(end.kept).toBeLessThanOrEqual(5)
})

/** Every refresh, through whatever's done to them: a player waiting behind the
 *  picture is muted, under it, and with black between; and never two heard. */
test('further players are never heard, nor seen before their turn', async ({ page }) => {
  await open(page, '24', true, '&spares=3')
  await page.evaluate(() => {
    const w = window as unknown as { __bad: Set<string>; __looks: number; __turns: number }
    w.__bad = new Set()
    w.__looks = w.__turns = 0
    const look = () => {
      w.__looks++
      let heard = 0
      document.querySelectorAll<HTMLElement>('[data-stage]').forEach((stage, i) => {
        const all = Array.from(stage.querySelectorAll('video'))
        const [own, ...more] = all
        const side = i ? 'new' : 'old'
        const front = more.filter((v) => v.style.zIndex !== '-1')
        if (front.length > 1) w.__bad.add(`${side}: ${front.length} further players on top`)
        if (front.length) w.__turns++
        for (const v of all) {
          const on = front.length ? v === front[0] : v === own
          if (!on && !v.muted) w.__bad.add(`${side}: one behind the picture isn't muted`)
          if (!v.muted && !v.paused) heard++
        }
        if (!more.length) return
        const black = stage.querySelector<HTMLElement>('span.bg-black')
        const below = black && more.every((v) => v.compareDocumentPosition(black) & Node.DOCUMENT_POSITION_FOLLOWING)
        if (!below || black.style.zIndex !== '-1' || !stage.classList.contains('isolate')) w.__bad.add(`${side}: nothing between its own picture and the others`)
      })
      if (heard > 1) w.__bad.add('two heard at once')
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  const sound = async (i: number) => page.getByRole('button', { name: /^Sound o(n|ff)$/ }).nth(i).click()
  await scrub(page, 'new', 40)
  await page.keyboard.press(' ')
  await page.waitForTimeout(4000)
  // The other cut is heard instead, as it plays, and back.
  await sound(0)
  await page.waitForTimeout(3000)
  await sound(1)
  await page.waitForTimeout(1500)
  // On its own, and together again, as it plays.
  for (const on of [false, true]) {
    await page.evaluate((x) => (window as unknown as { __twinGang: (on: boolean) => void }).__twinGang(x), on)
    await page.waitForTimeout(1500)
  }
  await page.keyboard.press(' ')
  // Round a loop with an edit in it, then old then new.
  await page.evaluate(
    ([o, p, n, q]) => (window as unknown as { __twin: () => { mark: (r: unknown) => void } }).__twin().mark({ old: { in: o, out: p }, new: { in: n, out: q } }),
    [OLD + 60, OLD + 110, NEW + 60, NEW + 102],
  )
  await scrub(page, 'new', 60)
  await page.keyboard.press('\\')
  await page.keyboard.press(' ')
  await page.waitForTimeout(6000)
  await page.keyboard.press(' ')
  await page.keyboard.press('6')
  await page.waitForTimeout(3000)
  const got = await page.evaluate(() => {
    const w = window as unknown as { __bad: Set<string>; __looks: number; __turns: number }
    return { bad: [...w.__bad], looks: w.__looks, turns: w.__turns }
  })
  expect(got.bad).toEqual([])
  // It did look, and further players did have their turns.
  expect(got.looks).toBeGreaterThan(200)
  expect(got.turns).toBeGreaterThan(20)
})

test('the film is fetched once for a cut and its further players, whoever signed the addresses', async ({ page, browserName }) => {
  // As the live server's: each of its processes signs its own addresses, and
  // the browser keeps nothing (Safari's engine doesn't, of a real film's size).
  let signer = 0
  const asked = new Map<string, number>()
  await page.route('**/qold24/**', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!
    if (name.endsWith('.m3u8')) {
      const by = ++signer
      const body = await (await route.fetch()).text()
      await route.fulfill({ contentType: 'application/vnd.apple.mpegurl', headers: { 'cache-control': 'no-store' }, body: body.replace(/(seg_\d+\.m4s|init\.mp4)/g, `$1?by=${by}`) })
      return
    }
    asked.set(name, (asked.get(name) ?? 0) + 1)
    const got = await route.fetch()
    await route.fulfill({ response: got, headers: { ...got.headers(), 'cache-control': 'no-store' } })
  })
  await open(page, '24', true, '&quick=1&spares=3')
  await page.waitForFunction(() => document.querySelectorAll('video').length === 5 && Array.from(document.querySelectorAll('video')).every((v) => v.readyState >= 3))
  await page.keyboard.press(' ')
  await page.waitForTimeout(20_000)
  await page.keyboard.press(' ')
  await still(page)
  const times = [...asked].filter(([, n]) => n > 1).map(([name, n]) => `${name} x${n}`)
  console.log(`${browserName}: ${signer} playlists; ${asked.size} pieces, more than once: ${times.join(', ') || 'none'}`)
  expect(signer).toBe(4)
  expect(asked.size).toBeGreaterThan(12)
  // (Its own player may be a piece ahead of what it was told, coming to rest.)
  expect(times.length).toBeLessThanOrEqual(2)
})

/** Players from the pool (lib/video-pool). `pictures`: every picture on screen
 *  in a pane from the moment it's put back until it has rested, by the number
 *  in it: never one of the film it had before. */
for (const keep of ['spares', 'earlier', 'earlier&carried=1'] as const) {
  test(`players kept (${keep}): bounded, empty while they wait, and never the last film's picture`, async ({ page, browserName }) => {
    test.setTimeout(240_000)
    await page.addInitScript(() => {
      const w = window as unknown as { __videos: Set<HTMLVideoElement> }
      w.__videos = new Set()
      const make = document.createElement.bind(document)
      document.createElement = ((tag: string, o?: ElementCreationOptions) => {
        const el = make(tag, o)
        if (tag === 'video') w.__videos.add(el as HTMLVideoElement)
        return el
      }) as typeof document.createElement
    })
    // What each pair opens on, made anew.
    const opens: Record<string, number[]> = {}
    for (const [clip, q] of [['quick', '&quick=1'], ['first', ''], ['tiny', '&tiny=1']]) {
      await page.goto(`/harness/twin?rate=24&spares=0${q}`)
      await page.waitForFunction(() => {
        const v = Array.from(document.querySelectorAll('video'))
        return v.length === 2 && v.every((x) => x.readyState >= 3 && !x.seeking)
      })
      await page.waitForTimeout(300)
      opens[clip] = await page.evaluate(() => Array.from(document.querySelectorAll('video')).map((v) => {
        const c = document.createElement('canvas')
        c.width = 384
        c.height = 64
        const g = c.getContext('2d')!
        g.drawImage(v, 0, 0, 384, 64)
        const px = g.getImageData(0, 24, 384, 1).data
        let n = 0
        for (let b = 0; b < 12; b++) if (px[Math.floor(((b + 0.5) * 384) / 12) * 4] > 128) n |= 1 << b
        return n
      }))
    }
    await page.goto(`/harness/twin?rate=24&quick=1&spares=3&keep=${keep}`)
    const there = () => page.waitForFunction(() => {
      const v = Array.from(document.querySelectorAll('video'))
      return v.length === 5 && v.every((x) => x.readyState >= 3 && !x.seeking)
    }, undefined, { timeout: 30_000 })
    await there()
    type Pool = { made: number; handed: number; lost: number; waiting: Record<string, number> }
    const pool = () => page.evaluate(() => (window as unknown as { __twinPool: () => unknown }).__twinPool() as never) as Promise<Pool>
    const asked: string[] = []
    page.on('request', (r) => /\.(m4s|mp4|m3u8)/.test(r.url()) && asked.push(r.url()))
    const clips = ['quick', 'first', 'tiny'] as const
    let reopen: number[] = []
    let firstMade = 0
    for (let k = 0; k < 15; k++) {
      // Played a while, some of the time; left as it plays, or still loading.
      if (k % 3 !== 2) {
        await page.keyboard.press(' ')
        await page.waitForTimeout(700)
      }
      await page.evaluate(() => (window as unknown as { __twinShown: (on: boolean) => void }).__twinShown(false))
      await page.waitForFunction(() => !document.querySelector('video'))
      await page.waitForTimeout(250)
      const before = asked.length
      const idle = await page.evaluate(() => {
        const all = Array.from((window as unknown as { __videos: Set<HTMLVideoElement> }).__videos).filter((v) => !v.isConnected && (v.src || v.querySelector('source')))
        return { n: all.length, playing: all.filter((v) => !v.paused).length, film: all.filter((v) => v.buffered.length).length, shown: all.filter((v) => v.style.opacity !== '0').length }
      })
      await page.waitForTimeout(400)
      const p = await pool()
      if (k === 0) firstMade = p.made
      expect({ k, ...idle, asking: asked.length - before }).toEqual({ k, n: { spares: 3, earlier: 4, 'earlier&carried=1': 5 }[keep], playing: 0, film: 0, shown: 0, asking: 0 })
      expect(p.waiting).toEqual({ earlier: keep === 'spares' ? 0 : 1, spare: 1, silent: 2, carried: keep === 'earlier&carried=1' ? 1 : 0 })
      // Another pair of cuts, twice in three; put back, and watched.
      const clip = clips[k % 3 === 1 ? (k - 1) % 3 : k % 3]
      const seen = await page.evaluate(
        ({ clip }) =>
          new Promise<{ ms: number; pictures: number[]; sizes: string[] }>((resolve) => {
            const w = window as unknown as { __twinShown: (on: boolean) => void; __twinClip: (c: string) => void }
            const c = document.createElement('canvas')
            c.width = 384
            c.height = 64
            const g = c.getContext('2d', { willReadFrequently: true })!
            const pictures = new Set<number>()
            const sizes = new Set<string>()
            const t0 = performance.now()
            let ms = 0
            let rest = 0
            w.__twinClip(clip)
            w.__twinShown(true)
            const look = () => {
              const panes = Array.from(document.querySelectorAll('[data-stage]')).map((s) => Array.from(s.querySelectorAll('video')).find((v) => v.style.zIndex !== '-1'))
              for (const v of panes) {
                if (!v || v.style.opacity === '0' || v.readyState < 1) continue
                sizes.add(`${v.videoWidth}x${v.videoHeight}`)
                g.clearRect(0, 0, 384, 64)
                g.drawImage(v, 0, 0, 384, 64)
                const px = g.getImageData(0, 24, 384, 1).data
                if (!px[3]) continue
                let n = 0
                for (let b = 0; b < 12; b++) if (px[Math.floor(((b + 0.5) * 384) / 12) * 4] > 128) n |= 1 << b
                pictures.add(n)
              }
              const up = panes.length === 2 && panes.every((v) => v && v.style.opacity !== '0' && v.readyState >= 3 && !v.seeking)
              if (up && !ms) ms = performance.now() - t0
              if (up && ++rest > 20) return resolve({ ms, pictures: [...pictures], sizes: [...sizes] })
              if (performance.now() - t0 > 20_000) return resolve({ ms: -1, pictures: [...pictures], sizes: [...sizes] })
              requestAnimationFrame(look)
            }
            requestAnimationFrame(look)
          }),
        { clip },
      )
      reopen.push(seen.ms)
      expect(seen.ms, `visit ${k} came back`).toBeGreaterThan(0)
      expect({ k, clip, others: seen.pictures.filter((n) => !opens[clip].includes(n)) }).toEqual({ k, clip, others: [] })
      await there()
    }
    const p = await pool()
    reopen = reopen.sort((a, b) => a - b)
    console.log(`${browserName} keep=${keep}: 15 visits, three pairs: ${p.made} streams made (${firstMade} for the first), ${p.handed} handed on, ${p.lost} lost; picture back in ${reopen[7].toFixed(0)} ms (middle), ${reopen[14].toFixed(0)} at most`)
    expect(p.lost).toBe(0)
    // One each: the pool is never added to after the first visit.
    expect(p.made).toBe(firstMade)
  })
}
