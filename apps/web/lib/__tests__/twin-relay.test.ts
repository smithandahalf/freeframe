import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import quick from '@/app/harness/twin/quick.json'
import { linksFor } from '../twin-coverage'
import { makeLinks, match, type Link, type Which } from '../twin-links'
import { makeTransport, type TwinState } from '../twin-transport'
import { beats, Film } from './film'

const at = (f: number, fps: number) => (f + 0.5) / fps

/** The earlier cut with `spares` more players of itself. */
function world(links: Link[], { fps = 24, spares = 3, safari = true, uneven = 30, settles = 0, slow = 0, silent = false } = {}) {
  beats.clear()
  const long = 200
  const decks = Array.from({ length: spares + 1 }, () => new Film(long))
  const lead = new Film(long)
  for (const v of [lead, ...decks]) {
    v.lag = safari ? 200 : 40
    v.hop = 100
    v.uneven = uneven
    if (safari) {
      v.beat = 4096 / 48000
      v.boast = 420
      v.settles = settles
      v.slow = v === lead ? 0 : slow
    }
    v.tells = fps
    v.listen()
  }
  if (silent) for (const v of decks.slice(2)) v.dataset.silent = '1'
  let front = 0
  let still: number | null = null
  let taken = 0
  /** The leader's own still, while both run up to a pair. */
  let over: number | null = null
  let copy = 0
  let state: TwinState | null = null
  const told: string[] = []
  const loop: { of: [number, number] | null } = { of: null }
  const kept: { old: number | null } = { old: null }
  const frame = (v: Film) => Math.floor(v.currentTime * fps + 1e-6)
  const t = makeTransport({
    cut: (w) => ({ video: (w === 'old' ? decks[0] : lead) as unknown as HTMLVideoElement, startFrame: 0, frameOffset: 0, fps }),
    muted: (w) => w === 'old',
    grab: (w) => {
      if (w === 'new') copy = drawn(lead)
      else taken = Math.floor(decks[front].picture * fps + 1e-6)
      return true
    },
    cover: (w) => void (w === 'old' ? (still = taken) : (over = copy)),
    uncover: (w) => void (w === 'old' ? (still = null) : (over = null)),
    changed: (s) => (state = s),
    trims: () => !safari,
    decks: (w) => (w === 'old' ? (decks as unknown as HTMLVideoElement[]) : []),
    front: (_w, i) => (front = i),
    told: (x) => told.push(`${Math.round(performance.now())} ${x}`),
    loop: (w) => (w === 'new' ? loop.of?.[0] ?? null : null),
    loopEnd: (w) => (w === 'new' ? loop.of?.[1] ?? null : null),
    keep: (w) => {
      if (w === 'old') kept.old = seen()
    },
    putKept: (w) => {
      if (w === 'old') still = kept.old
    },
  })
  t.setLinks(links, true)
  t.look()
  const drawn = (v: Film) => Math.floor(v.picture * fps + 1e-6)
  const seen = () => still ?? drawn(decks[front])
  /** Runs on, and says what was seen. */
  const watch = (ms: number) => {
    const wrong: string[] = []
    let should = 0
    let does = 0
    let hold = 0
    let longest = 0
    let waited = 0
    let uneven = 0
    const met = new Set<Link>()
    const shown = new Set<Link>()
    for (let k = 0; k < ms / 4; k++) {
      vi.advanceTimersByTime(4)
      const n = over ?? drawn(lead)
      const m = match(links, 'new', n)
      const o = seen()
      // Both waiting, on what goes together: that's no picture beside another.
      if (lead.paused || lead.seeking || over !== null) {
        waited += 4
        if (m.runs && Math.abs(o - m.frame) > 1) uneven += 4
        continue
      }
      const live = still === null && !decks[front].paused
      if (m.link && m.runs) {
        // (Come to from its start: else it was half gone before the count began.)
        if (k > 0 && n <= m.link[0] + 2) met.add(m.link)
        should++
        if (live && Math.abs(o - m.frame) <= 1) {
          does++
          shown.add(m.link)
          longest = Math.max(longest, hold)
          hold = 0
        } else hold += 4
      } else hold = 0
      // Nothing seen but what goes with the leader near here, or the last that did.
      const near = [-3, -2, -1, 0, 1].some((e) => Math.abs(match(links, 'new', n + e).frame - o) <= 1)
      if (live && !near) wrong.push(`${n}: ${o}, not ${m.frame}`)
    }
    return { wrong, waited, uneven, moving: does / (should || 1), longest: Math.max(longest, hold), skipped: [...met].filter((l) => !shown.has(l)).length, of: met.size }
  }
  return { loop, t, lead, decks, seen, watch, told, frame, state: () => state!, front: () => front, still: () => still, over: () => over }
}

const same = (nIn: number, nOut: number, oIn: number): Link => [nIn, nOut, oIn, oIn + nOut - nIn, 1]
const QUICK = makeLinks(linksFor(quick.old as [number, number][], quick.new as [number, number][]), null)

describe('players taking turns', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  for (const safari of [true, false]) {
    for (const fps of [24, 24000 / 1001, 60000 / 1001]) {
      it(`${safari ? 'Safari' : 'Chrome'}, ${fps.toFixed(2)}: a quickly cut scene is followed with hardly a hold, and no wrong picture`, () => {
        const w = world(QUICK, { fps, safari })
        vi.advanceTimersByTime(800)
        w.t.play()
        vi.advanceTimersByTime(2500)
        const seeks = w.lead.seeks
        const got = w.watch(((805 - 2.5 * fps) / fps) * 1000 - 300)
        expect(got.wrong).toEqual([])
        expect(got.skipped).toBe(0)
        expect(got.moving > 0.8).toBe(true)
        expect(got.longest < 250).toBe(true)
        expect([w.lead.seeks, w.lead.plays, w.lead.playbackRate]).toEqual([seeks, 1, 1])
      })
    }
  }

  for (const fps of [24, 60000 / 1001]) {
    it(`${fps.toFixed(2)}: clocks that are slow to come back to the truth, and starts that are now and then late`, () => {
      const w = world(QUICK, { fps, settles: 700, slow: 80 })
      vi.advanceTimersByTime(800)
      w.t.play()
      const got = w.watch((805 / fps) * 1000 - 300)
      expect(got.wrong).toEqual([])
      expect(got.moving > 0.7).toBe(true)
      expect(got.longest < 1500).toBe(true)
    })
  }

  for (const fps of [24, 24000 / 1001, 60000 / 1001]) {
    it(`${fps.toFixed(2)}: without sound tracks, neither slow clocks nor late starts matter`, () => {
      const w = world(QUICK, { fps, settles: 700, slow: 80, silent: true })
      vi.advanceTimersByTime(800)
      w.t.play()
      const got = w.watch((805 / fps) * 1000 - 300)
      expect(got.wrong).toEqual([])
      expect(got.moving > (fps > 30 ? 0.72 : 0.9)).toBe(true)
      expect(got.longest < 700).toBe(true)
    })
  }

  it('played a second time: up once, and it stays up', () => {
    const w = world(QUICK, { silent: true })
    w.lead.waits = true
    vi.advanceTimersByTime(800)
    for (let k = 0; k < 4; k++) {
      w.told.length = 0
      w.t.play()
      vi.advanceTimersByTime(k ? 1400 : 7000)
      // (The first time through it learns how long a start takes.)
      if (k) expect(w.told.filter((x) => /shown/.test(x)).length).toBe(1)
      w.t.pause()
      vi.advanceTimersByTime(900)
      w.t.put({ new: 0 }, 'new')
      vi.advanceTimersByTime(1200)
    }
  })

  it('a picture that stops while its clock goes on: a still at once, and another takes over', () => {
    const w = world([same(0, 100, 0), same(100, 700, 108)], { silent: true })
    vi.advanceTimersByTime(800)
    w.t.play()
    vi.advanceTimersByTime(5200)
    const bad = w.front()
    expect(bad >= 2).toBe(true)
    w.decks[bad].stops = w.decks[bad].currentTime
    vi.advanceTimersByTime(400)
    expect(w.told.some((x) => /astray/.test(x))).toBe(true)
    expect(w.told.some((x) => /plain way/.test(x))).toBe(false)
    // (Both wait on the pair, and go on from it together.)
    vi.advanceTimersByTime(3000)
    expect(w.told.some((x) => /plain way/.test(x))).toBe(false)
    expect([w.front() !== bad, w.still()]).toEqual([true, null])
    expect(Math.abs(w.seen() - w.frame(w.lead) - 8) <= 1).toBe(true)
  })

  it('a page that stutters: no picture runs past the end of its shot', () => {
    // Every few refreshes one comes some 50 ms late.
    const real = globalThis.requestAnimationFrame
    const g = globalThis as { requestAnimationFrame: unknown }
    let late = 0
    g.requestAnimationFrame = (cb: FrameRequestCallback) =>
      real((t) => {
        const now = performance.now()
        const slot = Math.floor(now / 170)
        if (now - slot * 170 < 50) {
          late++
          setTimeout(() => cb(performance.now()), 50 - (now - slot * 170))
        } else cb(t)
      })
    try {
      const w = world(QUICK, { silent: true })
      vi.advanceTimersByTime(800)
      w.t.play()
      vi.advanceTimersByTime(3000)
      const past: string[] = []
      for (let k = 0; k < 7000; k++) {
        vi.advanceTimersByTime(4)
        const o = w.seen()
        if (w.still() === null && !QUICK.some((l) => o >= l[2] && o < l[3])) past.push(`${w.frame(w.lead)}: ${o}`)
      }
      expect(late > 100).toBe(true)
      expect(past).toEqual([])
    } finally {
      g.requestAnimationFrame = real
    }
  })

  for (const [ms, from] of [[200, 256], [400, 251]]) {
    it(`the page stands ${ms} ms through an edit: the still that goes up is of the shot just gone`, () => {
      // Refreshes only come while the page isn't held up.
      const real = globalThis.requestAnimationFrame
      let held: FrameRequestCallback[] | null = null
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => (held ? held.push(cb) : real(cb))) as typeof requestAnimationFrame
      try {
        const w = world([same(0, 100, 0), same(148, 260, 100), same(308, 700, 212)], { silent: true })
        vi.advanceTimersByTime(800)
        w.t.play()
        while (w.frame(w.lead) < from) vi.advanceTimersByTime(4)
        expect(w.still()).toBe(null)
        held = []
        vi.advanceTimersByTime(ms)
        const late: FrameRequestCallback[] = held
        held = null
        for (const cb of late) real(cb)
        vi.advanceTimersByTime(40)
        const s = w.still()!
        expect([s >= from - 48 - 5, s <= 211]).toEqual([true, true])
      } finally {
        globalThis.requestAnimationFrame = real
      }
    })
  }

  it('a machine that can\'t keep them in step: the plain way, exact', () => {
    const w = world([same(0, 100, 0), same(100, 900, 108)], { silent: true, fps: 60000 / 1001 })
    for (const d of w.decks.slice(2)) d.trails = 0.035
    vi.advanceTimersByTime(800)
    w.t.play()
    vi.advanceTimersByTime(7500)
    expect(w.told.some((x) => /the plain way/.test(x))).toBe(true)
    expect([w.front(), w.still(), w.over(), w.lead.paused]).toEqual([0, null, null, false])
    expect(Math.abs(w.seen() - w.frame(w.lead) - 8) <= 1).toBe(true)
  })

  it('a start one beat out, taken for a clock ahead of itself, is never seen', () => {
    for (let q = 0; q < 4; q++) {
      const w = world(QUICK, { fps: 60000 / 1001, spares: 4, slow: 80 })
      vi.advanceTimersByTime(800 + q * 31)
      w.t.play()
      expect(w.watch(7000).wrong).toEqual([])
    }
  })

  for (const ms of [300, 1040, 1780, 2890, 4000, 5480, 6960, 8810]) {
    it(`stopped after ${ms} ms: its own player is up, on the frame that goes with the leader`, () => {
      const w = world(QUICK)
      vi.advanceTimersByTime(800)
      w.t.play()
      vi.advanceTimersByTime(ms)
      w.t.pause()
      vi.advanceTimersByTime(900)
      expect([w.front(), w.still(), w.decks.every((d) => d.paused), w.lead.paused]).toEqual([0, null, true, true])
      expect(w.frame(w.decks[0])).toBe(match(QUICK, 'new', w.frame(w.lead)).frame)
    })
  }

  it('where there is nothing to match, the last picture that did stays, and it is there as the match comes back', () => {
    const w = world([same(0, 100, 0), same(148, 400, 100)])
    vi.advanceTimersByTime(800)
    w.t.play()
    vi.advanceTimersByTime(3000)
    while (w.frame(w.lead) < 125) vi.advanceTimersByTime(4)
    expect(w.seen()).toBe(99)
    expect(w.state().shows.old).toBe('none')
    const got = w.watch(4000)
    expect(got.wrong).toEqual([])
    expect(got.longest < 130).toBe(true)
  })

  it('back in Gang as it plays, and let go again', () => {
    const w = world(QUICK)
    w.t.setGang(false)
    w.t.play()
    vi.advanceTimersByTime(3000)
    const [seeks, plays] = [w.lead.seeks, w.lead.plays]
    w.t.setGang(true)
    vi.advanceTimersByTime(1500)
    // Not touched, whatever the other has to do to join it.
    expect([w.lead.seeks, w.lead.plays]).toEqual([seeks, plays])
    const got = w.watch(6000)
    expect(got.wrong).toEqual([])
    expect(got.moving > 0.75).toBe(true)
    w.t.setGang(false)
    vi.advanceTimersByTime(1200)
    expect([w.front(), w.still(), w.lead.paused]).toEqual([0, null, false])
    expect(w.decks.slice(1).every((d) => d.paused)).toBe(true)
  })

  for (const ms of [120, 2500]) {
    it(`the leader has to load, ${ms} ms: what goes with it stands too, and comes again`, () => {
      const w = world(QUICK)
      vi.advanceTimersByTime(800)
      w.t.play()
      vi.advanceTimersByTime(5200)
      const was = w.frame(w.lead)
      w.lead.readyState = 2
      vi.advanceTimersByTime(ms)
      expect(w.frame(w.lead)).toBe(was)
      expect(Math.abs(w.seen() - match(QUICK, 'new', was).frame) <= 1).toBe(true)
      w.lead.readyState = 4
      vi.advanceTimersByTime(1500)
      const got = w.watch(5000)
      expect(got.wrong).toEqual([])
      expect(got.moving > 0.85).toBe(true)
    })
  }

  for (const silent of [false, true]) {
    for (const [what, share] of [['now and then', 0.33], ['always', 1.1]] as const) {
      it(`seeks that take a second ${what}${silent ? ', without sound tracks' : ''}: both wait on a pair, and go on in step`, () => {
        const w = world(QUICK, { silent })
        for (const d of w.decks) {
          let k = 0
          Object.defineProperty(d, 'hop', { get: () => ((++k * 0.618) % 1 < share ? 1000 : 150) })
        }
        vi.advanceTimersByTime(800)
        w.t.play()
        const got = w.watch(22000)
        expect(got.wrong).toEqual([])
        expect(got.skipped <= 1).toBe(true)
        // The leader never runs on beside the shot before for longer than this
        // (it was up to 2.2 s).
        expect(got.longest <= 500).toBe(true)
        if (silent) expect(w.told.some((x) => /in step|as good as/.test(x))).toBe(true)
        expect(w.told.some((x) => /as it is/.test(x))).toBe(false)
        expect([w.lead.volume, ...w.decks.map((d) => d.volume)]).toEqual([1, 1, 1, 1, 1])
      })
    }
  }

  it('a machine that never gets them in step: both stop on a pair, and say so', () => {
    const w = world([same(0, 100, 0), same(100, 900, 108)], { silent: true })
    vi.advanceTimersByTime(800)
    w.t.play()
    while (w.frame(w.lead) < 60) vi.advanceTimersByTime(4)
    // From here on no picture but the leader's keeps up.
    for (const d of w.decks) d.trails = 0.4
    const got = w.watch(60000)
    expect(got.longest <= 750).toBe(true)
    expect(w.told.some((x) => /both stop on it/.test(x))).toBe(true)
    expect([w.lead.paused, w.over(), w.still(), w.state().playing, w.state().shows.old]).toEqual([true, null, null, false, 'behind'])
    expect(w.seen()).toBe(match([same(0, 100, 0), same(100, 900, 108)], 'new', w.frame(w.lead)).frame)
    expect(w.lead.volume).toBe(1)
  })

  it('by its own player alone, on a computer that starts it late: put right, not given up on', () => {
    for (const safari of [true, false]) {
      for (const fps of [24, 60000 / 1001]) {
        const w = world(QUICK, { fps, spares: 0, safari, slow: 40 })
        vi.advanceTimersByTime(800)
        w.t.play()
        const got = w.watch(40000)
        expect(got.wrong).toEqual([])
        expect(w.told.some((x) => /both stop on it/.test(x))).toBe(false)
      }
    }
  })

  it('stopped on the way up to a pair: on the pair, both, with the sound as it was', () => {
    for (const ms of [100, 500, 900, 1300, 1700]) {
      const w = world(QUICK)
      vi.advanceTimersByTime(800)
      w.t.play()
      vi.advanceTimersByTime(5200)
      w.lead.readyState = 2
      vi.advanceTimersByTime(120)
      w.lead.readyState = 4
      while (w.over() === null) vi.advanceTimersByTime(4)
      const on = w.over()!
      vi.advanceTimersByTime(ms)
      if (w.over() === null) continue
      w.t.pause()
      vi.advanceTimersByTime(900)
      expect([w.frame(w.lead), w.over(), w.still(), w.lead.paused, w.lead.volume]).toEqual([on, null, null, true, 1])
      expect(w.seen()).toBe(match(QUICK, 'new', on).frame)
    }
  })

  it('a player that has no film yet: the old way, until it has', () => {
    const w = world([same(0, 100, 0), same(100, 700, 108)])
    for (const d of w.decks.slice(1)) d.readyState = 0
    vi.advanceTimersByTime(500)
    w.t.play()
    vi.advanceTimersByTime(7000)
    expect(w.front()).toBe(0)
    expect(w.frame(w.decks[0]) - w.frame(w.lead)).toBe(8)
  })
})

describe('round a loop, with further players', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const links: Link[] = [[0, 100, 0, 100, 1], [100, 1200, 108, 1208, 1]]
  it("those behind the picture are at its start before it goes round: only the leader has to go", () => {
    const w = world(links, { silent: true })
    const [from, to] = [40 / 24, 220 / 24]
    w.loop.of = [from, to]
    w.t.put({ new: at(40, 24) }, 'new')
    w.watch(2000)
    w.t.play()
    for (let turn = 0; turn < 3; turn++) {
      while (w.lead.currentTime < to) vi.advanceTimersByTime(4)
      const before = w.decks.slice(0, 2).map((v) => v.seeks)
      w.t.again('new', from)
      // (It starts a beat after the leader, and holds the first picture until then.)
      const wrong: string[] = []
      for (let ms = 0; ms < 700; ms += 4) {
        vi.advanceTimersByTime(4)
        const n = Math.floor(w.lead.picture * 24 + 1e-6)
        if (!w.lead.seeking && (w.seen() > n + 1 || w.seen() < n - 3 || w.seen() < 40)) wrong.push(`${w.seen()}/${n} after ${ms}`)
      }
      expect(w.decks.slice(0, 2).map((v, i) => v.seeks - before[i])).toEqual([0, 0])
      expect(wrong).toEqual([])
      expect(w.lead.currentTime > from + 0.05).toBe(true)
    }
  })
  it('stopped after they have gone there: both on the frame it stopped on', () => {
    const w = world(links, { silent: true })
    w.loop.of = [40 / 24, 220 / 24]
    w.t.put({ new: at(40, 24) }, 'new')
    w.watch(2000)
    w.t.play()
    while (w.lead.currentTime < 210 / 24) vi.advanceTimersByTime(4)
    w.t.pause()
    vi.advanceTimersByTime(1500)
    const n = Math.floor(w.lead.picture * 24 + 1e-6)
    expect(w.seen()).toBe(n + 8)
  })
})
