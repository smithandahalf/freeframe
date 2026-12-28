import { execSync } from 'node:child_process'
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

/** Everything the browser runs in, MB and % of a core: its pages, its GPU and
 *  its decoders (macOS runs those apart). */
function machine(browser: string) {
  const out = execSync('ps -axo rss=,%cpu=,command=', { maxBuffer: 1 << 26 }).toString().split('\n')
  const is = browser === 'webkit' ? /webkit|WebKit/ : /chrom|Chrom/
  const sum = (re: RegExp, not?: RegExp) => out.filter((l) => re.test(l) && !(not && not.test(l)) && !/node |ps -axo|npm|pnpm/.test(l)).map((l) => l.trim().split(/\s+/)).reduce((a, [r, c]) => ({ mb: a.mb + Number(r) / 1024, cpu: a.cpu + Number(c), n: a.n + 1 }), { mb: 0, cpu: 0, n: 0 })
  const all = sum(is)
  const dec = sum(/VTDecoderXPCService/)
  return { mb: Math.round(all.mb), cpu: Math.round(all.cpu), decoders: dec.n, decMb: Math.round(dec.mb) }
}
const players = (page: Page) => page.evaluate(() => {
  const v = Array.from(document.querySelectorAll('video'))
  const held = (x: HTMLVideoElement) => { let s = 0; for (let i = 0; i < x.buffered.length; i++) s += x.buffered.end(i) - x.buffered.start(i); return Math.round(s) }
  const q = v.map((x) => x.getVideoPlaybackQuality?.())
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
  return { videos: v.length, loaded: v.filter((x) => x.readyState > 0).length, going: v.filter((x) => !x.paused).length, buffered: v.map(held).join('+'), dropped: q.reduce((a, x) => a + (x?.droppedVideoFrames ?? 0), 0), frames: q.reduce((a, x) => a + (x?.totalVideoFrames ?? 0), 0), js: m ? Math.round(m.usedJSHeapSize / 1e6) : null }
})
const MIN = 60_000

test('one player, a long film, played on', async ({ page, browserName }) => {
  test.setTimeout(12 * MIN)
  await page.goto('/harness/playback?rate=24')
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 3)
  console.log(`SUS ${browserName} film start`, JSON.stringify({ ...machine(browserName), ...(await players(page)) }))
  await page.evaluate(() => { const v = document.querySelector('video')!; v.muted = true; void v.play() })
  for (let i = 1; i <= 10; i++) {
    await page.waitForTimeout(28_000)
    console.log(`SUS ${browserName} film ${Math.round(i * 28)}s at ${await page.evaluate(() => Math.round(document.querySelector('video')!.currentTime))}`, JSON.stringify({ ...machine(browserName), ...(await players(page)) }))
  }
  for (let i = 0; i < 30; i++) { await page.evaluate((t) => { document.querySelector('video')!.currentTime = t }, 10 + ((i * 97) % 270)); await page.waitForTimeout(500) }
  console.log(`SUS ${browserName} film after 30 jumps`, JSON.stringify({ ...machine(browserName), ...(await players(page)) }))
})

test('Gang, round and round', async ({ page, browserName }) => {
  test.setTimeout(20 * MIN)
  await open(page, '24')
  const range = (a: number, b: number, c: number, d: number) => page.evaluate(([o, p, n, q]) => (window as unknown as { __twin: () => { mark: (r: unknown) => void } }).__twin().mark({ old: { in: o, out: p }, new: { in: n, out: q } }), [OLD + a, OLD + b, NEW + c, NEW + d])
  await range(60, 300, 60, 330)
  await scrub(page, 'new', 60)
  await page.keyboard.press('\\')
  await page.evaluate(() => { (window as unknown as { __ffTold: string[] }).__ffTold = [] })
  console.log(`SUS ${browserName} gang start`, JSON.stringify({ ...machine(browserName), ...(await players(page)) }))
  await page.keyboard.press(' ')
  for (let i = 1; i <= 6; i++) {
    await page.waitForTimeout(24_000)
    await watch(page, true)
    await page.waitForTimeout(6_000)
    await watch(page, false)
    const got = await rows(page)
    // Round a loop the order starts again: only what goes with nothing, and black.
    const may = new Set(CUT.new.map((_, f) => goesWith('new', f).picture))
    const bad = got.filter((r) => !may.has(r.old) || !CUT.new.includes(r.new)).map((r) => `${r.new}/${r.old}${r.held.old ? '*' : ''}`)
    const near = got.filter((r) => !r.held.old).map((r) => Math.abs(CUT.old.indexOf(r.old) - CUT.old.indexOf(goesWith('new', CUT.new.indexOf(r.new)).picture)))
    // Apart on screen, nothing over either: what led up to it.
    const off = (r: Row) => (r.held.old || r.held.new ? 0 : CUT.old.indexOf(r.old) - CUT.old.indexOf(goesWith('new', CUT.new.indexOf(r.new)).picture))
    const far = got.map((r, k) => [k, off(r)] as const).filter(([, d]) => Math.abs(d) > 3)
    const told = await page.evaluate(() => { const w = window as unknown as { __ffTold: string[] }; const x = w.__ffTold; w.__ffTold = []; return x })
    if (i <= 3) console.log(`TOLD ${browserName} ${i} from ${Math.round(got[0].at)}\n   ${told.filter((x) => Number(x.split(' ')[0]) > got[0].at - 2500).slice(0, 90).join('\n   ')}`)
    if (far.length && i <= 8) console.log(`FAR ${browserName} ${far.length}/${got.length}: ${far.slice(0, 40).filter((_, k) => k % 8 === 0).map(([k]) => got.slice(Math.max(0, k - 3), k + 4).map((x) => `${Math.round(x.at - got[0].at)} n${CUT.new.indexOf(x.new)}${x.held.new ? '*' : ''}${x.going.new ? '>' : ''}/o${CUT.old.indexOf(x.old)}${x.held.old ? '*' : ''}${x.going.old ? '>' : ''}${x.spare ? 's' : ''}(${off(x)})`).join(' ')).join(' || ')}`)
    {
      // The later cut moving on while the earlier one's picture isn't the one that
      // goes with it, still or not; and both standing.
      let ran = 0, off2 = 0, run = 0, most = 0, stood = 0, alone = 0, since = got[0].at
      const where: string[] = []
      for (let k = 1; k < got.length; k++) {
        const [p, r] = [got[k - 1], got[k]]
        const ms = r.at - p.at
        const f = CUT.new.indexOf(r.new), pair = goesWith('new', f)
        if (r.new !== p.new) since = r.at
        const wrong = Math.abs(CUT.old.indexOf(r.old) - CUT.old.indexOf(pair.picture)) > 1
        if (r.at - since > 250) { stood += ms; if (wrong) alone += ms; run = 0; continue }
        if (pair.note) { run = 0; continue }
        ran += ms
        if (wrong) { off2 += ms; run += ms; if (run > most) most = run; if (run > 400 && run - ms <= 400) where.push(`${Math.round(r.at)} n${f}/o${CUT.old.indexOf(r.old)}${r.held.old ? '*' : ''}`) } else run = 0
      }
      console.log(`APART ${browserName} ${i}: ran ${Math.round(ran)} ms with a match, ${Math.round(off2)} beside another picture, longest ${Math.round(most)}; stood ${Math.round(stood)}, of it unpaired ${Math.round(alone)}; past 400 ms at ${where.join(', ')}; waits: ${told.filter((x) => /wait|go on|not in|plain/.test(x)).join(' | ')}`)
    }
    console.log(`SUS ${browserName} gang ${i * 30}s`, JSON.stringify({ ...machine(browserName), ...(await players(page)), looks: got.length, oldHeld: got.filter((r) => r.held.old).length, newHeld: got.filter((r) => r.held.new).length, bad: bad.slice(0, 6), within1: +(near.filter((x) => x <= 1).length / (near.length || 1)).toFixed(3), most: Math.max(0, ...near) }))
  }
  await page.keyboard.press(' ')
  await still(page)
  await exact(page, 'new', 'stopped after ten minutes')
})

test('Gang put away and brought back', async ({ page, browserName }) => {
  test.setTimeout(12 * MIN)
  await open(page, '24')
  for (let i = 0; i <= 40; i++) {
    if (i % 8 === 0) console.log(`SUS ${browserName} visits ${i}`, JSON.stringify({ ...machine(browserName), ...(await players(page)) }))
    await page.evaluate(() => (window as unknown as { __twinShown: (on: boolean) => void }).__twinShown(false))
    await page.waitForTimeout(300)
    await page.evaluate(() => (window as unknown as { __twinShown: (on: boolean) => void }).__twinShown(true))
    await page.waitForFunction(() => { const v = Array.from(document.querySelectorAll('video:not([data-spare])')) as HTMLVideoElement[]; return v.length >= 2 && v.every((x) => x.readyState >= 3 && !x.seeking) })
    await scrub(page, 'new', 40 + i * 9)
    await page.keyboard.press(' '); await page.waitForTimeout(1500); await page.keyboard.press(' ')
  }
  await still(page)
  console.log(`SUS ${browserName} visits done`, JSON.stringify({ ...machine(browserName), ...(await players(page)) }))
})
