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
        return { t: top.currentTime, n: number(held ? still : top), held, going: !held && !top.paused, spare: top !== all[0], note: stage.querySelector('[role=status]')?.textContent ?? '' }
      }
      const [o, n] = [side(0), side(1)]
      return { at: performance.now(), clock: [o.t, n.t], old: o.n, new: n.n, held: { old: o.held, new: n.held }, going: { old: o.going, new: n.going }, spare: o.spare, note: { old: o.note, new: n.note } }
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
  page.waitForFunction(([i, t, own]) => document.querySelectorAll<HTMLVideoElement>(own)[i].currentTime >= t, [by === 'old' ? 0 : 1, f / fps, OWN] as const, { timeout: 40_000 })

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

const LOOPS = [
  ...RATES.map(({ key, fps }) => ({ key, fps, a: 20, b: 132 })),
  { key: '24', fps: 24, a: 60, b: 92 },
  { key: '24', fps: 24, a: 20, b: 132, from: 60 },
] as { key: string; fps: number; a: number; b: number; from?: number }[]
for (const { key, fps, a, b, from } of LOOPS) for (let k = 0; k < Number(process.env.TAKES ?? 10); k++) test(`${key} ${a}-${b}${from ? ` from ${from}` : ''} take ${k}`, async ({ page }) => {
  await open(page, key)
  await page.evaluate(
    ([o, p, n, q]) => {
      const w = window as unknown as { __twin: () => { mark: (r: unknown) => void } }
      w.__twin().mark({ old: { in: o, out: p }, new: { in: n, out: q } })
    },
    [OLD + a, OLD + b + 8, NEW + a, NEW + b],
  )
  await still(page)
  if (from) await scrub(page, 'new', from)
  await page.waitForTimeout(700)
  await page.evaluate(() => {
    const w = window as unknown as { __ev: [number, string][] }
    w.__ev = []
    document.querySelectorAll('[data-stage]').forEach((s, i) => s.querySelectorAll('video').forEach((v, k) => {
      for (const e of ['seeking', 'seeked', 'canplay', 'play', 'playing', 'pause', 'waiting']) v.addEventListener(e, () => w.__ev.push([performance.now(), `${i ? 'new' : 'old'}${k || ''} ${e} ${v.currentTime.toFixed(3)}`]))
    }))
  })
  await page.keyboard.press('\\')
  await watch(page, true)
  await page.keyboard.press(' ')
  await page.waitForTimeout(8000)
  await page.keyboard.press(' ')
  await watch(page, false)
  const all = (await rows(page)) as (Row & { clock: number[] })[]
  const begins = Math.max(0, all.findIndex((r) => CUT.new.indexOf(r.new) >= (from ?? a)))
  const seen = all.slice(begins)
  const order = CUT.new.map((_, f) => goesWith('new', f).picture)
  const tol = Math.max(1, Math.round(0.035 * fps))
  const at = seen.map((r) => CUT.new.indexOf(r.new))
  const where = (p: number) => CUT.old.indexOf(p)
  const out = { rounds: 0, n: seen.length, right: 0, behind: 0, ahead: 0, across: 0, nothing: 0, pause: [] as number[], back: [] as number[], never: 0, refresh: 0, worst: 0, first: 0, notes: [] as string[] }
  const gaps = seen.slice(1).map((r, i) => r.at - seen[i].at).sort((x, y) => x - y)
  out.refresh = Math.round(gaps[gaps.length >> 1])
  out.worst = Math.round(gaps[Math.floor(gaps.length * 0.99)])
  let edge = -1
  for (const [i, r] of seen.entries()) {
    const f = at[i]
    if (f < 0) continue
    if (i > 0 && f < at[i - 1] - 10) {
      out.rounds++
      if (edge >= 0) out.never++
      edge = -1
      if (r.new === CUT.new[a] && r.old === order[a]) out.first++
      else out.notes.push(`first ${r.new}/${r.old} want ${CUT.new[a]}/${order[a]}`)
      let j = i
      while (j < seen.length - 1 && at[j] <= a + 1) j++
      let h = i
      while (h > 0 && at[h - 1] === at[i - 1]) h--
      out.pause.push(Math.round(seen[j].at - seen[h].at))
      if (k < 2 && out.rounds < 3) {
        const t0 = seen[h].at
        const ev = await page.evaluate(([x, y]) => (window as unknown as { __ev: [number, string][] }).__ev.filter((e) => e[0] >= x && e[0] <= y), [t0 - 20, seen[j].at + 20])
        console.log(`EV ${key} ${a}-${b} pause ${Math.round(seen[j].at - t0)}: still at ${Math.round(seen[i].at - t0)}; ${ev.map((e) => `${Math.round(e[0] - t0)} ${e[1]}`).join('; ')}`)
      }
    }
    if (i > 0 && at[i - 1] >= 0 && at[i - 1] < 72 && f >= 72) edge = r.at
    const want = where(order[f])
    const d = where(r.old) - want
    if (!order.includes(r.old)) {
      out.nothing++
      if (out.notes.length < 6) out.notes.push(`nothing ${r.new}/${r.old}${r.held.old ? 's' : ''}`)
    } else if (Math.abs(d) <= tol) {
      out.right++
      if (edge >= 0 && f >= 72 && r.old >= 2000) {
        out.back.push(Math.round(r.at - edge))
        edge = -1
      }
    } else if ((f - a < 10 && d > 30) || (b - f < 10 && d < -80)) out.across++
    else if (d < 0) out.behind++
    else out.ahead++
    if (Math.abs(d) > tol && d > 0 && d < 30 && out.notes.length < 6) {
      const c = r.clock[0] * fps - r.clock[1] * fps - (want - f)
      out.notes.push(`ahead ${r.new}/${r.old}${r.held.new ? 'S' : ''}${r.held.old ? 's' : ''} clocks ${c.toFixed(1)} gap ${i ? Math.round(r.at - seen[i - 1].at) : 0}`)
    }
  }
  console.log(`OUT ${key} ${a}-${b}${from ? `/${from}` : ''} ${JSON.stringify(out)}`)
})
