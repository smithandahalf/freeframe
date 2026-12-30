import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { linksOf, makeLinks, match, type Link, type Which } from '../twin-links'
import { shortAudioBuffers, warmingAudioClock } from '../playback-latency'
import { makeTransport, type TwinState } from '../twin-transport'

vi.mock('../playback-latency', () => ({ shortAudioBuffers: vi.fn(() => false), warmingAudioClock: vi.fn(() => false) }))

const beats = new Set<number>()
/** A player as the engines behave: it takes a while to seek and to get going. */
class Film {
  currentSrc = 'film'
  buffered = { length: 0 }
  readyState = 4
  error: { code: number } | null = null
  ended = false
  paused = true
  private moving = false
  duration: number
  private speed = 1
  get playbackRate() {
    return this.speed
  }
  /** Chrome loses a moment at each change of speed. */
  set playbackRate(r: number) {
    this.run()
    if (r !== this.speed && !this.paused) this.from = Math.max(this.from, performance.now() + this.turn)
    this.speed = r
  }
  turn = 0
  seeks = 0
  plays = 0
  /** Safari's engine: it starts on the beat of the sound output, s, and two
   *  never on the same one. */
  beat = 0
  private go(from: number) {
    if (!this.beat) return from
    const g = this.beat * 1000
    let n = Math.ceil(from / g - 1e-9)
    if (beats.has(n)) n++
    beats.add(n)
    return n * g
  }
  /** ms from play() to moving, and to seek. */
  lag = 250
  hop = 120
  /** ...and up to so much more, unevenly. */
  uneven = 0
  private t = 0
  private at = 0
  private from = 0
  private land = 0
  constructor(duration: number) {
    this.duration = duration
  }
  private run() {
    const now = performance.now()
    if (this.moving && now >= this.land) this.moving = false
    if (!this.paused && !this.moving && this.readyState >= 3) {
      const start = Math.max(this.at, this.from)
      if (now > start) {
        this.t = Math.min(this.duration, this.t + ((now - start) / 1000) * this.playbackRate)
        if (this.t >= this.duration) this.ended = this.paused = true
      }
    }
    this.at = now
  }
  get seeking() {
    this.run()
    return this.moving
  }
  /** Safari's engine, as measured on the Mac Studio: for this long after
   *  play(), ms, the clock reads a beat further on than it is. */
  boast = 0
  private told = 0
  get currentTime() {
    this.run()
    const now = performance.now()
    if (this.boast && !this.paused && now < this.told && now > this.from - this.beat * 1000) {
      return this.t + (Math.min(now - this.from + this.beat * 1000, this.beat * 1000) / 1000) * this.speed
    }
    return this.t
  }
  set currentTime(t: number) {
    this.run()
    this.t = t
    this.ended = false
    this.moving = true
    this.seeks++
    this.land = performance.now() + this.hop + (this.uneven ? (this.seeks * 37) % this.uneven : 0)
    this.from = this.paused ? this.land : this.go(this.land + this.lag)
  }
  play() {
    this.run()
    if (this.paused) {
      this.plays++
      this.told = performance.now() + this.boast
      this.from = this.go(Math.max(performance.now(), this.land) + this.lag)
    }
    this.paused = false
    return Promise.resolve()
  }
  pause() {
    this.run()
    this.paused = true
  }
}

const FPS = 24
/** Which picture each cut shows at a frame: what's on screen, to hold the two against each other. */
function world(links: Link[], opts: { fpsOld?: number; trims?: boolean; oldOffset?: () => number; loopStart?: (side: Which) => number | null } = {}) {
  const fpsOld = opts.fpsOld ?? FPS
  const film = { old: new Film(60), new: new Film(60) }
  const covered: Record<Which, number | null> = { old: null, new: null }
  const taken: Record<Which, number> = { old: 0, new: 0 }
  let state: TwinState | null = null
  let muted: Record<Which, boolean> = { old: true, new: false }
  const fps = { old: fpsOld, new: FPS }
  const frame = (w: Which) => Math.floor(film[w].currentTime * fps[w] + 1e-6)
  const t = makeTransport({
    cut: (w) => ({ video: film[w] as unknown as HTMLVideoElement, startFrame: 0, frameOffset: w === 'old' ? opts.oldOffset?.() ?? 0 : 0, fps: fps[w] }),
    muted: (w) => muted[w],
    trims: () => opts.trims ?? true,
    loopStart: opts.loopStart,
    snapshot: w => {
      const saved = frame(w)
      return () => { taken[w] = saved }
    },
    grab: (w) => {
      taken[w] = frame(w)
      return true
    },
    cover: (w) => {
      covered[w] = taken[w]
    },
    uncover: (w) => {
      covered[w] = null
    },
    changed: (s) => {
      state = s
    },
  })
  t.setLinks(links, true)
  /** What's seen: the still, or the player. */
  const seen = (w: Which) => covered[w] ?? frame(w)
  /** Runs on, holding every refresh against the map; returns what was wrong. */
  const watch = (ms: number, by: Which = 'new') => {
    const wrong: string[] = []
    let held = 0
    let apart = 0
    let n = 0
    const it: Which = by === 'new' ? 'old' : 'new'
    for (let k = 0; k < ms / 8; k++) {
      vi.advanceTimersByTime(8)
      const at = frame(by)
      const m = match(links, by, at)
      const other = seen(it)
      n++
      if (covered[it] !== null) held++
      const d = other - m.frame
      if (m.runs && covered[it] === null && Math.abs(d) >= 1) apart++
      // Never a picture that goes with nothing near here: within a frame of the
      // last few it should have shown, or still.
      const ok = covered[it] !== null || [-1, 0, 1].some((e) => {
        const near = match(links, by, at + e)
        return Math.abs(other - near.frame) <= 1
      })
      if (!ok) wrong.push(`${by} ${at}: ${it} ${other}, not ${m.frame}`)
    }
    return { wrong, held, apart: apart / n }
  }
  return { film, t, frame, seen, watch, covered, state: () => state!, mute: (m: Record<Which, boolean>) => (muted = m) }
}

const same = (nIn: number, nOut: number, oIn: number): Link => [nIn, nOut, oIn, oIn + nOut - nIn, 1]
const at = (f: number) => (f + 0.5) / FPS

describe('the change map, for two players', () => {
  const links = makeLinks([[0, 40, 0, 40, 1], [40, 100, 40, 100, 1], [100, 192, 108, 200, 1], [240, 300, 200, 260, 1], [300, 340, 260, 280, 0]], null)
  it('joins what carries on in both', () => {
    expect(links.length).toBe(4)
    expect(links[0]).toEqual([0, 100, 0, 100, 1])
  })
  it('goes by the pictures, not the timecodes', () => {
    expect(match(links, 'new', 99).frame).toBe(99)
    expect(match(links, 'new', 100).frame).toBe(108)
    expect(match(links, 'old', 108).frame).toBe(100)
  })
  it('says when nothing goes with it, and holds the last picture that did', () => {
    expect(match(links, 'new', 200)).toEqual({ link: null, what: 'none', frame: 199, runs: false })
    expect(match(links, 'old', 104)).toEqual({ link: null, what: 'none', frame: 99, runs: false })
  })
  it('puts them together from the changes for a server that does not send them', () => {
    const ev = (rec_in: number, rec_out: number, speed = 1) => ({ rec_in, rec_out, speed })
    const change = (kind: string, n: object, o: object, more = {}) => ({ kind, new: n, old: o, ...more })
    const d = {
      // Extended by 10 at the head and 5 at the tail; the same; faster now.
      sync: [[0, 65, -10], [65, 100, 50], [100, 120, 90]],
      changes: [
        change('trimmed', ev(0, 65), ev(0, 50)),
        change('trimmed', ev(100, 120, 2), ev(90, 130)),
        change('replaced', ev(120, 150), ev(130, 140)),
        change('replaced', ev(5, 9), ev(5, 9), { overlay: true }),
      ],
    } as unknown as Parameters<typeof linksOf>[0]
    expect(linksOf(d)).toEqual([[10, 60, 0, 50, 1], [65, 100, 50, 85, 1], [100, 120, 90, 130, 2], [120, 150, 130, 140, 0]])
  })
  it('says a replaced shot is one, and holds its end when it is shorter', () => {
    expect(match(links, 'new', 305).what).toBe('replaced')
    expect(match(links, 'new', 330)).toEqual({ link: links[3], what: 'none', frame: 279, runs: false })
  })
})

describe('ganged', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('the same cut twice: no seeks, and together however unevenly they start', () => {
    const w = world([same(0, 1440, 0)])
    w.film.old.lag = 360
    w.film.new.lag = 220
    w.t.play()
    w.watch(1200)
    const { wrong, apart } = w.watch(20000)
    expect(wrong).toEqual([])
    expect(apart < 0.05).toBe(true)
    expect([w.film.old.seeks, w.film.new.seeks]).toEqual([0, 0])
    expect(w.film.new.playbackRate).toBe(1)
  })

  it('a player that loses a moment at every change of speed still settles', () => {
    const w = world([same(0, 1440, 0)])
    w.film.old.lag = 360
    w.film.old.turn = 40
    w.t.play()
    w.watch(4000)
    let changes = 0
    let was = w.film.old.playbackRate
    for (let i = 0; i < 1000; i++) {
      vi.advanceTimersByTime(16)
      if (w.film.old.playbackRate !== was) changes++
      was = w.film.old.playbackRate
    }
    expect(changes).toBe(0)
    expect(w.watch(5000).apart < 0.35).toBe(true)
  })

  for (const [name, beat] of [['48', 4096 / 48000], ['44.1', 4096 / 44100]] as const) {
    it(`starting on the beat of the sound output, as Safari's engine does (${name} kHz): exact, at its first go, its speed never touched`, () => {
      for (const lag of [180, 233, 271]) {
        beats.clear()
        const w = world([same(0, 100, 0), same(100, 300, 108), same(348, 1440, 308)], { trims: false })
        w.film.old.beat = w.film.new.beat = beat
        w.film.old.boast = w.film.new.boast = 420
        w.film.old.lag = w.film.new.lag = lag
        const wrong: string[] = []
        // The first times it learns how long this machine takes.
        for (let i = 0; i < 3; i++) {
          w.t.scrub('new', at(0))
          w.t.scrubEnd()
          vi.advanceTimersByTime(500)
          w.t.play()
          wrong.push(...w.watch(16000).wrong)
          w.t.pause()
          vi.advanceTimersByTime(500)
        }
        expect(wrong).toEqual([])
        w.t.scrub('new', at(0))
        w.t.scrubEnd()
        vi.advanceTimersByTime(500)
        const seeks = w.film.old.seeks
        w.t.play()
        const got = w.watch(16000)
        expect(got.wrong).toEqual([])
        // Three moves (the start and two changed cuts), one go each, and under a
        // still for two seconds at most in all, beside the material it lacks.
        expect(w.film.old.seeks - seeks <= 5).toBe(true)
        // (Room for one of them done twice.)
        expect(got.held * 8 < 2100 + 2000).toBe(true)
        expect(got.apart < 0.05).toBe(true)
        expect([w.film.old.playbackRate, w.film.new.playbackRate]).toEqual([1, 1])
      }
    })
  }

  it('drops the silent speed correction when sound switches mid-correction', () => {
    const w = world([same(0, 1440, 0)])
    w.film.old.lag = 80
    w.t.play()
    for (let i = 0; i < 200 && w.film.old.playbackRate === 1; i++) vi.advanceTimersByTime(16)
    expect(w.film.old.playbackRate).not.toBe(1)
    w.mute({ old: false, new: true })
    vi.advanceTimersByTime(18)
    expect(w.film.old.playbackRate).toBe(1)
  })

  it('restores sound before unmuting even while the leader is being trimmed', () => {
    const w = world([same(0, 1440, 0)])
    w.film.old.lag = 80
    w.t.play()
    w.mute({old:false, new:true})
    for (let i=0;i<200 && w.film.new.playbackRate===1;i++) vi.advanceTimersByTime(16)
    expect(w.film.new.playbackRate).not.toBe(1)
    w.t.soundChanging()
    expect(w.film.new.playbackRate).toBe(1)
    expect(w.film.old.playbackRate).toBe(1)
  })

  it('a heard cut is never sped up or slowed to match', () => {
    const w = world([same(0, 1440, 0)])
    w.film.new.lag = 420
    w.t.play()
    for (let i = 0; i < 300; i++) {
      vi.advanceTimersByTime(16)
      expect(w.film.new.playbackRate).toBe(1)
    }
  })

  it('a trimmed shot: the other cut skips what was taken out, with no wrong picture', () => {
    const links = [same(0, 100, 0), same(100, 400, 108)]
    const w = world(links)
    w.t.play()
    const { wrong } = w.watch(9000)
    expect(wrong).toEqual([])
    expect(w.frame('old') - w.frame('new')).toBe(8)
    expect(w.film.new.seeks).toBe(0)
  })

  it('added material: the other cut holds its last matching picture, says so, and is moving when it comes back', () => {
    const links = [same(0, 100, 0), same(148, 400, 100)]
    const w = world(links)
    w.t.play()
    while (w.frame('new') < 120) vi.advanceTimersByTime(8)
    expect(w.seen('old')).toBe(99)
    expect(w.state().shows.old).toBe('none')
    const { wrong } = w.watch(3000)
    expect(wrong).toEqual([])
    expect(w.state().shows.old).toBe('same')
    expect(w.frame('new') - w.frame('old')).toBe(48)
    // Once it has learnt how long this player takes, it's there on the cut.
    for (let i = 0; i < 4; i++) {
      w.t.pause()
      w.t.scrub('new', at(60))
      w.t.scrubEnd()
      vi.advanceTimersByTime(500)
      w.t.play()
      while (w.frame('new') < 151) vi.advanceTimersByTime(8)
    }
    expect(w.covered.old).toBe(null)
  })

  it('pausing leaves both on frames that go together', () => {
    const links = [same(0, 100, 0), same(148, 400, 100)]
    for (const ms of [700, 2222, 3000, 5000, 5900, 6100, 6400, 7001, 8000]) {
      const w = world(links)
      w.t.play()
      vi.advanceTimersByTime(ms)
      w.t.pause()
      vi.advanceTimersByTime(600)
      expect(w.film.old.paused && w.film.new.paused).toBe(true)
      expect(w.covered.old).toBe(null)
      expect(w.frame('old')).toBe(match(links, 'new', w.frame('new')).frame)
      expect(w.film.old.playbackRate).toBe(1)
    }
  })

  it('steps, held down across an edit, land together on every frame', () => {
    const links = [same(0, 100, 0), same(100, 400, 108)]
    const w = world(links)
    w.t.scrub('new', at(95))
    w.t.scrubEnd()
    vi.advanceTimersByTime(500)
    for (let i = 0; i < 10; i++) {
      w.t.step(1)
      vi.advanceTimersByTime(30)
    }
    vi.advanceTimersByTime(600)
    expect([w.frame('new'), w.frame('old')]).toEqual([105, 113])
    for (let i = 0; i < 10; i++) w.t.step(-1)
    vi.advanceTimersByTime(600)
    expect([w.frame('new'), w.frame('old')]).toEqual([95, 95])
  })

  it('one has to load: both wait, and go on together', () => {
    const w = world([same(0, 1440, 0)])
    w.t.play()
    vi.advanceTimersByTime(3000)
    w.film.old.readyState = 2
    vi.advanceTimersByTime(600)
    expect(w.film.new.paused).toBe(true)
    expect(w.state().playing).toBe(true)
    w.film.old.readyState = 4
    vi.advanceTimersByTime(2000)
    expect(w.film.new.paused).toBe(false)
    expect(w.frame('old')).toBe(w.frame('new'))
  })

  it('one that never loads: neither starts alone, it is said, and Play tries afresh', () => {
    for (const bad of ['old', 'new'] as const) {
      const w = world([same(0, 1440, 0)])
      w.t.play()
      vi.advanceTimersByTime(3000)
      w.film[bad].readyState = 2
      const good = bad === 'old' ? 'new' : 'old'
      vi.advanceTimersByTime(1000)
      expect(w.film[good].paused).toBe(true)
      expect(w.state().shows[bad]).toBe('loading')
      const plays = [w.film.old.plays, w.film.new.plays]
      const seeks = w.film[bad].seeks
      // Long past where it used to give up and start the other by itself.
      vi.advanceTimersByTime(20000)
      expect([w.film.old.plays, w.film.new.plays]).toEqual(plays)
      expect(w.film[bad].seeks > seeks).toBe(true)
      vi.advanceTimersByTime(20000)
      expect([w.film.old.plays, w.film.new.plays]).toEqual(plays)
      expect([w.state().playing, w.state().shows[bad], w.state().shows[good]]).toEqual([false, 'failed', 'same'])
      // Tried again, still not there: still neither.
      w.t.play()
      vi.advanceTimersByTime(10000)
      expect([w.film.old.plays, w.film.new.plays]).toEqual(plays)
      expect(w.state().shows[bad]).toBe('loading')
      w.film[bad].readyState = 4
      vi.advanceTimersByTime(3000)
      expect([w.film.old.paused, w.film.new.paused, w.state().shows[bad]]).toEqual([false, false, 'same'])
      expect(w.watch(3000).wrong).toEqual([])
    }
  })

  it('bounds the first audio clock handoff and never holds a warm start', () => {
    vi.mocked(warmingAudioClock).mockReturnValue(true)
    try {
      const w = world([same(0, 1440, 0)])
      w.t.play()
      vi.advanceTimersByTime(100)
      expect(w.film.old.plays + w.film.new.plays).toBe(0)
      vi.advanceTimersByTime(120)
      expect([w.film.old.plays, w.film.new.plays]).toEqual([1, 1])
    } finally {
      vi.mocked(warmingAudioClock).mockReturnValue(false)
    }
    const warm = world([same(0, 1440, 0)])
    warm.t.play()
    vi.advanceTimersByTime(50)
    expect([warm.film.old.plays, warm.film.new.plays]).toEqual([1, 1])
  })

  it('keeps a visible short-buffer follower at normal speed for sub-frame drift', () => {
    vi.mocked(shortAudioBuffers).mockReturnValue(true)
    try {
      const w = world([same(0, 1440, 0)])
      for (const film of Object.values(w.film)) {
        Object.defineProperty(film, 'buffered', { value: { length: 0 } })
      }
      w.film.new.lag = 40
      w.film.old.lag = 65
      w.t.play()
      vi.advanceTimersByTime(180)
      expect(w.covered.old).toBeNull()
      expect(w.film.old.playbackRate).toBe(1)
      expect(w.film.old.seeks).toBe(0)
    } finally {
      vi.mocked(shortAudioBuffers).mockReturnValue(false)
    }
  })

  it.each(['old', 'new'] as const)('parks both before %s runs dry and resumes without a backward seek', side => {
    vi.mocked(shortAudioBuffers).mockReturnValue(side === 'old')
    try {
      const w = world([same(0, 1440, 0)])
      let end = 2
      for (const film of Object.values(w.film)) {
        Object.defineProperty(film, 'buffered', { value: {
          length: 1, start: () => 0, end: () => film === w.film[side] ? end : 60,
        } })
      }
      w.t.play()
      vi.advanceTimersByTime(2900)
      expect(w.film.new.paused && w.film.old.paused).toBe(true)
      expect(w.film[side].currentTime).toBeLessThan(end)
      end = 8
      vi.advanceTimersByTime(500)
      expect(w.film.old.paused || w.film.new.paused).toBe(false)
      expect(w.film.old.seeks + w.film.new.seeks).toBe(0)
    } finally {
      vi.mocked(shortAudioBuffers).mockReturnValue(false)
    }
  })

  it('re-pairs a dry follower before restarting on the short clock', () => {
    const w = world([same(0, 1440, 0)])
    w.t.play()
    vi.advanceTimersByTime(2000)
    w.film.old.readyState = 2
    vi.advanceTimersByTime(500)
    expect(w.film.new.paused).toBe(true)
    w.film.old.readyState = 4
    vi.advanceTimersByTime(90)
    expect(w.frame('old')).toBe(w.frame('new'))
  })

  it('buffering on and off: every start is of both', () => {
    const w = world([same(0, 1440, 0)])
    w.t.play()
    vi.advanceTimersByTime(2000)
    for (let i = 0; i < 6; i++) {
      w.film.old.readyState = 2
      vi.advanceTimersByTime(7000)
      expect(w.film.new.paused).toBe(true)
      w.film.old.readyState = 4
      vi.advanceTimersByTime(900)
      expect([w.film.old.paused, w.film.new.paused]).toEqual([false, false])
    }
    expect([w.film.old.plays, w.film.new.plays]).toEqual([7, 7])
  })

  it('its picture gone while it plays: both wait, and it comes back', () => {
    const w = world([same(0, 1440, 0)])
    w.t.play()
    vi.advanceTimersByTime(2000)
    w.film.old.error = { code: 2 }
    vi.advanceTimersByTime(12000)
    expect(w.film.new.paused).toBe(true)
    expect(w.state().shows.old).toBe('loading')
    w.film.old.error = null
    vi.advanceTimersByTime(2000)
    expect(w.film.new.paused).toBe(false)
    expect(w.watch(2000).wrong).toEqual([])
  })

  it('at a changed cut with nothing loaded there: the leader waits for it', () => {
    const w = world([same(0, 100, 0), same(100, 1400, 150)])
    w.t.play()
    while (w.frame('new') < 98) vi.advanceTimersByTime(8)
    while (!w.film.old.seeking) vi.advanceTimersByTime(8)
    w.film.old.readyState = 1
    vi.advanceTimersByTime(3000)
    expect(w.film.new.paused).toBe(true)
    // Its still, of the last that matched (by the clock, up to one short).
    expect([98, 99].includes(w.seen('old'))).toBe(true)
    w.film.old.readyState = 4
    vi.advanceTimersByTime(2500)
    expect(w.film.new.paused).toBe(false)
    expect(w.watch(2000).wrong).toEqual([])
  })

  it('J and L go together, faster with each press', () => {
    const links = [same(0, 100, 0), same(100, 1400, 108)]
    const w = world(links)
    w.t.scrub('new', at(300))
    w.t.scrubEnd()
    vi.advanceTimersByTime(400)
    w.t.forward()
    w.t.forward()
    expect(w.film.new.playbackRate).toBe(1)
    vi.advanceTimersByTime(3000)
    expect(w.film.new.playbackRate).toBe(2)
    expect(w.watch(2000).wrong).toEqual([])
    w.t.back()
    vi.advanceTimersByTime(1500)
    expect(w.state().playing).toBe(true)
    w.t.pause()
    vi.advanceTimersByTime(600)
    expect(w.frame('old')).toBe(match(links, 'new', w.frame('new')).frame)
  })

  it('a removed shot is seen when its own cut leads', () => {
    const links = [same(0, 100, 0), same(100, 400, 150)]
    const w = world(links)
    w.t.put({ old: at(70) }, 'old', true)
    vi.advanceTimersByTime(400)
    expect(w.frame('new')).toBe(70)
    w.t.play()
    while (w.frame('old') < 130) vi.advanceTimersByTime(8)
    expect(w.seen('new')).toBe(99)
    expect(w.state().shows.new).toBe('none')
    const { wrong } = w.watch(3000, 'old')
    expect(wrong).toEqual([])
    expect(w.frame('old') - w.frame('new')).toBe(50)
  })

  it('cuts at different rates stay on the same picture', () => {
    const w = world([same(0, 1400, 0)], { fpsOld: 24000 / 1001 })
    w.t.play()
    w.watch(1500)
    expect(w.watch(30000).wrong).toEqual([])
  })

  it('no change map: they run together from where they are', () => {
    const w = world([])
    w.t.setLinks([], false)
    w.film.old.currentTime = at(10)
    w.film.new.currentTime = at(30)
    vi.advanceTimersByTime(300)
    w.t.play()
    vi.advanceTimersByTime(3000)
    expect(w.frame('new') - w.frame('old')).toBe(20)
    expect(w.state().shows.old).toBe('same')
  })
})

describe('taking over a picture that is already playing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('it plays on untouched, and the other cut joins it on the right frame', () => {
    const w = world([same(0, 100, 0), same(100, 1400, 108)])
    w.film.new.currentTime = at(130)
    vi.advanceTimersByTime(300)
    void w.film.new.play()
    vi.advanceTimersByTime(700)
    const [plays, seeks, from] = [w.film.new.plays, w.film.new.seeks, w.film.new.currentTime]
    // Gang was on from the start: turning it on does nothing.
    w.t.setGang(true)
    expect(w.t.adopt('new')).toBe(true)
    expect(w.state().playing).toBe(true)
    expect(w.state().shows.old).toBe('loading')
    vi.advanceTimersByTime(2500)
    expect([w.film.new.plays, w.film.new.seeks, w.film.new.playbackRate]).toEqual([plays, seeks, 1])
    expect(Math.abs(w.film.new.currentTime - from - 2.5) < 0.01).toBe(true)
    expect([w.film.old.paused, w.covered.old, w.state().shows.old]).toEqual([false, null, 'same'])
    expect(w.watch(4000).wrong).toEqual([])
    w.t.pause()
    vi.advanceTimersByTime(600)
    expect(w.frame('old') - w.frame('new')).toBe(8)
  })

  it('at its own speed, and never stopped while the other loads', () => {
    const w = world([same(0, 1440, 0)])
    w.film.new.playbackRate = 1.5
    void w.film.new.play()
    vi.advanceTimersByTime(700)
    w.film.old.readyState = 0
    w.t.adopt('new')
    const [plays, from] = [w.film.new.plays, w.film.new.currentTime]
    vi.advanceTimersByTime(15000)
    expect([w.film.new.paused, w.film.new.plays, w.film.new.playbackRate]).toEqual([false, plays, 1.5])
    expect(Math.abs(w.film.new.currentTime - from - 22.5) < 0.01).toBe(true)
    expect(w.state().shows.old).toBe('loading')
    w.film.old.readyState = 4
    vi.advanceTimersByTime(14000)
    expect([w.film.old.paused, w.covered.old]).toEqual([false, null])
    expect(Math.abs(w.frame('old') - w.frame('new')) <= 1).toBe(true)
  })

  it('in material the other cut does not have: it holds until they meet', () => {
    const w = world([same(0, 100, 0), same(200, 1400, 100)])
    w.film.new.currentTime = at(120)
    vi.advanceTimersByTime(300)
    void w.film.new.play()
    vi.advanceTimersByTime(500)
    w.t.adopt('new')
    vi.advanceTimersByTime(600)
    expect([w.seen('old'), w.state().shows.old]).toEqual([99, 'none'])
    vi.advanceTimersByTime(4000)
    expect(w.frame('new') - w.frame('old')).toBe(100)
  })

  it('stopped, it is only selected; independent, only it is taken', () => {
    const w = world([same(0, 1440, 0)])
    expect(w.t.adopt('old')).toBe(false)
    expect([w.state().active, w.state().playing]).toEqual(['old', false])
    w.t.setGang(false)
    void w.film.new.play()
    vi.advanceTimersByTime(500)
    expect(w.t.adopt('new')).toBe(true)
    expect([w.state().active, w.state().playing, w.film.old.paused]).toEqual(['new', true, true])
    w.t.pause()
    vi.advanceTimersByTime(300)
    expect(w.film.new.paused).toBe(true)
  })
})

describe("Safari's engine: what a leader is timed by belongs to that leader, there", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
    beats.clear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const safari = (links: Link[]) => {
    const w = world(links, { trims: false })
    w.film.old.beat = w.film.new.beat = 4096 / 48000
    w.film.old.boast = w.film.new.boast = 420
    return w
  }
  const ms = (n: number) => vi.advanceTimersByTime(n)
  /** ms until the other cut is up and moving with the leader. */
  const joins = (w: ReturnType<typeof world>, it: Which) => {
    for (let t = 0; t < 40000; t += 16) {
      if (w.covered[it] === null && !w.film[it].paused && w.state().shows[it] === 'same') return t
      ms(16)
    }
    return Infinity
  }
  const IDENTICAL = [same(0, 1440, 0)]

  it('releases a fast scrub directly onto the last mapped pair before Space', () => {
    const w = safari([same(0, 1200, 8)])
    w.film.old.hop = 600
    w.t.scrub('new', at(60))
    ms(20)
    w.t.scrub('new', at(240))
    w.t.scrub('new', at(420))
    w.t.scrubEnd()
    expect(w.frame('new')).toBe(420)
    expect(w.frame('old')).toBe(428)
    expect(w.film.old.seeks).toBe(2)
    w.t.play()
    ms(300)
    expect(w.film.new.plays).toBe(0)
    expect(w.film.old.plays).toBe(0)
    ms(1800)
    expect(w.film.old.plays).toBeGreaterThan(0)
    expect(w.film.new.plays).toBeGreaterThan(0)
  })

  it('starts a prepared pair on seek completion without waiting for another paint', () => {
    const w = safari(IDENTICAL)
    const events = new EventTarget()
    Object.assign(w.film.old, {
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
    })
    for (const film of Object.values(w.film)) Object.assign(film, { requestVideoFrameCallback: () => 1 })
    w.t.scrub('new', at(40))
    w.t.scrubEnd()
    ms(500)
    w.film.old.hop = 1
    w.t.play()
    ms(14)
    expect(w.film.new.plays).toBe(0)
    events.dispatchEvent(new Event('seeked'))
    events.dispatchEvent(new Event('canplay'))
    expect(w.film.new.plays).toBe(1)
    expect(w.film.old.plays).toBe(1)
  })

  it('waits for the opening seek, then starts both WebKit players in the same refresh', () => {
    const w = safari(IDENTICAL)
    w.film.old.hop = 480
    w.t.play()
    ms(320)
    expect(w.film.new.plays).toBe(0)
    expect(w.film.old.plays).toBe(0)
    for (let i = 0; i < 40 && !w.film.new.plays; i++) ms(16)
    expect(w.film.new.plays).toBe(1)
    expect(w.film.old.plays).toBe(1)
    expect(w.watch(1800).wrong).toEqual([])
    expect(w.covered.old).toBeNull()
  })

  it('keeps muted pre-roll hidden until the selected mapped frame is presented', () => {
    const w = safari([same(0, 120, 8)])
    const frames = new Map<Which, (time: number, meta: { mediaTime: number }) => void>()
    for (const side of ['old', 'new'] as const) {
      Object.assign(w.film[side], {
        addEventListener: vi.fn(),
        requestVideoFrameCallback: (cb: (time: number, meta: { mediaTime: number }) => void) => {
          frames.set(side, cb)
          return 1
        },
      })
    }
    w.t.scrub('new', at(10))
    w.t.scrubEnd()
    ms(500)
    w.t.play()
    ms(160)
    expect(w.frame('new')).toBe(10)
    expect(w.frame('old')).toBeLessThan(18)
    expect(w.seen('old')).toBe(18)
    while (w.frame('old') < 17 && performance.now() < 1500) ms(4)
    expect(w.frame('old')).toBe(17)
    frames.get('old')!(performance.now(), { mediaTime: 17 / FPS })
    expect(w.covered.old).toBe(18)
    while (w.frame('old') < 18 && performance.now() < 1500) ms(4)
    expect(w.frame('old')).toBe(18)
    frames.get('old')!(performance.now(), { mediaTime: 18 / FPS })
    expect(w.covered.old).toBeNull()
    expect(w.film.new.plays).toBe(1)
    expect(w.film.old.plays).toBe(1)
  })

  it('avoids fetching a preceding segment for a jump just inside a buffered one', () => {
    const w = safari(IDENTICAL)
    for (const film of Object.values(w.film)) Object.assign(film, {
      requestVideoFrameCallback: () => 1,
      buffered: { length: 1, start: () => 2, end: () => 4 },
    })
    w.t.scrub('new', at(48))
    w.t.scrubEnd()
    ms(160)
    w.t.play()
    ms(32)
    expect(w.film.old.currentTime).toBeGreaterThan(2)
    expect(w.seen('old')).toBe(48)
    expect(w.frame('new')).toBe(48)
  })

  it('never pre-rolls into the previous shot at a mapped edit', () => {
    const w = safari([same(0, 10, 0), same(10, 120, 40)])
    for (const film of Object.values(w.film)) {
      Object.assign(film, { addEventListener: vi.fn(), requestVideoFrameCallback: () => 1 })
    }
    w.t.scrub('new', at(10))
    w.t.scrubEnd()
    ms(500)
    w.t.play()
    ms(100)
    expect(w.frame('old')).toBeGreaterThanOrEqual(40)
    expect(w.seen('old')).toBe(40)
  })

  it('cancels a prepared WebKit start on Pause and restores the exact pair', () => {
    const w = safari(IDENTICAL)
    w.film.old.hop = 480
    w.t.play()
    ms(160)
    w.t.pause()
    ms(1400)
    expect(w.film.new.plays + w.film.old.plays).toBe(0)
    expect(w.frame('old')).toBe(w.frame('new'))
    expect(w.covered.old).toBeNull()
  })

  it('seeks that take unevenly long: still right the first time it starts', () => {
    for (const uneven of [40, 90, 140]) {
      beats.clear()
      const links = Array.from({ length: 12 }, (_, i) => same(i * 100, i * 100 + 100, i * 100 + 8 * i))
      const w = safari(links)
      w.film.old.uneven = uneven
      w.t.play()
      expect(w.watch(48000).wrong).toEqual([])
      // Eleven changed cuts and the start, and what it had to learn first.
      expect(w.film.old.plays <= 15).toBe(true)
    }
  })

  it('stretches too short to join: never a flash of one, nor of what follows it', () => {
    for (const trims of [false, true]) {
      for (let long = 4; long <= 40; long += 3) {
        beats.clear()
        // A shot of `long` frames, then one from elsewhere, five times over.
        const links: Link[] = []
        for (let i = 0; i < 5; i++) {
          links.push(same(i * 100, i * 100 + 100 - long, i * 200), same(i * 100 + 100 - long, i * 100 + 100, 1100 + i * 60))
        }
        const w = world(links, { trims })
        if (!trims) {
          w.film.old.beat = w.film.new.beat = 4096 / 48000
          w.film.old.boast = w.film.new.boast = 420
        }
        w.t.play()
        let up = 0
        let brief = ''
        for (let k = 0; k < 18000 / 8; k++) {
          ms(8)
          if (w.covered.old === null) up += 8
          else {
            // (Not the first refresh of all, before its start is covered.)
            if (up > 0 && up < 80 && w.frame('new') > 2) brief = `${long}: up for ${up} ms at ${w.frame('new')}`
            up = 0
          }
        }
        expect(brief).toBe('')
        w.t.pause()
        ms(700)
        expect(w.frame('old')).toBe(match(links, 'new', w.frame('new')).frame)
      }
    }
  })

  it('the page held up right through a changed cut: the still is of the shot before it, not what came after', () => {
    for (const trims of [false, true]) {
      beats.clear()
      const w = world([same(0, 100, 0), same(100, 1400, 300)], { trims })
      w.t.play()
      while (w.frame('new') < 95) ms(8)
      // Nothing looks for a second and a half; the players run on.
      const raf = globalThis.requestAnimationFrame
      const kept: FrameRequestCallback[] = []
      globalThis.requestAnimationFrame = (f) => (kept.push(f), 0)
      ms(1500)
      globalThis.requestAnimationFrame = raf
      expect(w.frame('old') >= 100).toBe(true)
      for (const f of kept) raf(f)
      ms(20)
      const still = w.covered.old
      expect(still !== null && still >= 85 && still <= 99).toBe(true)
      ms(2500)
      expect(w.watch(2000).wrong).toEqual([])
    }
  })

  it('back in Gang further back than it was left: joined at once, not when the leader gets to where it had been', () => {
    for (const by of ['new', 'old'] as const) {
      const it: Which = by === 'new' ? 'old' : 'new'
      const w = safari(IDENTICAL)
      w.t.scrub('new', at(720))
      w.t.scrubEnd()
      ms(500)
      w.t.play()
      ms(3000)
      w.t.pause()
      ms(500)
      w.t.setGang(false)
      w.t.select(by)
      w.t.scrub(by, at(48))
      w.t.scrubEnd()
      ms(500)
      w.t.play()
      ms(1000)
      const seeks = w.film[by].seeks
      w.t.setGang(true)
      expect(joins(w, it) < 2000).toBe(true)
      expect(w.film[by].seeks).toBe(seeks)
      const got = w.watch(4000, by)
      expect(got.wrong).toEqual([])
      expect(got.apart < 0.6).toBe(true)
    }
  })

  it('taken over further back than anything played before, either cut', () => {
    for (const by of ['new', 'old'] as const) {
      const it: Which = by === 'new' ? 'old' : 'new'
      const w = safari(IDENTICAL)
      w.t.scrub('new', at(900))
      w.t.scrubEnd()
      ms(500)
      w.t.play()
      ms(3000)
      w.t.pause()
      ms(500)
      w.film[by].currentTime = at(48)
      ms(300)
      void w.film[by].play()
      ms(1000)
      const [seeks, plays] = [w.film[by].seeks, w.film[by].plays]
      expect(w.t.adopt(by)).toBe(true)
      expect(joins(w, it) < 2000).toBe(true)
      expect([w.film[by].seeks, w.film[by].plays]).toEqual([seeks, plays])
      expect(w.watch(4000, by).wrong).toEqual([])
    }
  })

  it('the other cut leading, whose timecodes are far from the last one: joined at once each time', () => {
    // The same picture sits 600 frames earlier in the old cut.
    const w = safari([same(600, 1440, 0)])
    for (let i = 0; i < 4; i++) {
      const by: Which = i % 2 ? 'old' : 'new'
      const it: Which = by === 'new' ? 'old' : 'new'
      w.t.setGang(false)
      w.t.select(by)
      w.t.scrub(by, at(by === 'new' ? 900 - 40 * i : 300 - 40 * i))
      w.t.scrubEnd()
      ms(500)
      w.t.play()
      ms(1000)
      w.t.setGang(true)
      expect(joins(w, it) < 2000).toBe(true)
      expect(w.watch(2500, by).wrong).toEqual([])
      w.t.pause()
      ms(500)
      expect(w.frame('new') - w.frame('old')).toBe(600)
    }
  })

  it('reuses the marked pair only for that loop and map, and releases both on interruption', () => {
    let start = 10 / FPS
    const w = world([same(0, 1440, 8)], { loopStart: () => start })
    w.t.scrub('new', at(10))
    w.t.scrubEnd()
    ms(500)
    w.t.play()
    ms(1800)
    w.t.again('new', start)
    expect(w.covered).toEqual({ old: 18, new: 10 })
    ms(1800)
    start = 20 / FPS
    w.t.again('new', start)
    expect(w.covered.new).not.toBe(10)
    ms(1800)
    w.t.setLinks([same(0, 1440, 14)], true)
    w.t.again('new', start)
    expect(w.covered.old).not.toBe(28)
    w.t.pause()
    ms(500)
    expect(w.covered).toEqual({ old: null, new: null })
    expect([w.seen('old'), w.seen('new')]).toEqual([34, 20])
  })

  it('drops the saved pair when picture sync changes on the same video', () => {
    let offset = 0
    const start = 10 / FPS
    const w = world([same(0, 1440, 8)], { loopStart: () => start, oldOffset: () => offset })
    w.t.scrub('new', at(10))
    w.t.scrubEnd()
    ms(500)
    w.t.play()
    ms(1800)
    w.t.again('new', start)
    expect(w.covered).toEqual({ old: 18, new: 10 })
    ms(1800)
    offset = 3
    w.t.again('new', start)
    expect(w.covered.old).not.toBe(18)
    expect(w.covered.new).not.toBe(10)
  })

  it.each([true, false])('only skips the landing wait for two matching frame reports (matched %s)', (matched) => {
    const start = 10 / FPS
    const w = world([same(0, 1440, 8)], { loopStart: () => start })
    w.t.scrub('new', at(10))
    w.t.scrubEnd()
    ms(500)
    w.t.play()
    ms(1800)
    const callbacks = new Map<Which, (time: number, meta: { mediaTime: number }) => void>()
    for (const side of ['old', 'new'] as const) {
      Object.assign(w.film[side], {
        addEventListener: vi.fn(),
        requestVideoFrameCallback: (cb: (time: number, meta: { mediaTime: number }) => void) => {
          callbacks.set(side, cb)
          return 1
        },
      })
    }
    w.t.again('new', start)
    ms(121)
    callbacks.get('new')!(performance.now(), { mediaTime: start })
    callbacks.get('old')!(performance.now(), { mediaTime: (matched ? 18 : 19) / FPS })
    ms(32)
    expect(w.film.new.paused).toBe(!matched)
    ms(65)
    expect(w.film.new.paused).toBe(false)
  })

  it('invalidates both stills when only the other In changes', () => {
    let otherStart = 18 / FPS
    const start = 10 / FPS
    const w = world([same(0, 1440, 8)], { loopStart: side => side === 'new' ? start : otherStart })
    w.t.scrub('new', at(10))
    w.t.scrubEnd()
    ms(500)
    w.t.play()
    ms(1800)
    w.t.again('new', start)
    expect(w.covered).toEqual({ old: 18, new: 10 })
    ms(1800)
    otherStart = 27 / FPS
    w.t.again('new', start)
    expect(w.covered.old).not.toBe(18)
    expect(w.covered.new).not.toBe(10)
  })

  it('restores the mapped frame before lifting the cover when the audio clock changes during startup', () => {
    const opts = { trims: false }
    const w = world([same(0, 1440, 0)], opts)
    for (const film of Object.values(w.film)) {
      Object.assign(film, { requestVideoFrameCallback: () => 1, addEventListener: () => {} })
    }
    w.t.scrub('new', at(292))
    w.t.scrubEnd()
    vi.advanceTimersByTime(400)
    expect([w.frame('old'), w.frame('new')]).toEqual([292, 292])
    w.t.play()
    vi.advanceTimersByTime(40)
    expect([w.frame('old'), w.seen('old')]).toEqual([290, 292])
    opts.trims = true
    for (let i = 0; i < 80 && w.film.new.paused; i++) vi.advanceTimersByTime(8)
    expect(w.film.new.paused).toBe(false)
    expect(w.covered.old).toBeNull()
    expect([w.frame('old'), w.frame('new')]).toEqual([292, 292])
  })

  it('starts under both stills and discards a cached pair when the source changes', () => {
    const start = 10 / FPS
    const w = world([same(0, 1440, 8)], { loopStart: () => start, trims: false })
    w.t.scrub('new', at(10))
    w.t.scrubEnd()
    ms(500)
    w.t.play()
    ms(1800)
    w.t.again('new', start)
    ms(144)
    expect(w.film.new.paused).toBe(false)
    expect(w.covered).toEqual({ old: 18, new: 10 })
    ms(64)
    expect(w.covered.new).toBeNull()
    ms(1500)
    w.film.old.currentSrc = 'other-cut'
    w.t.again('new', start)
    expect(w.covered.new).not.toBe(10)
  })

  it.each([6, 12, 24])('keeps rapid %i-frame edits mapped through repeated restarts', length => {
    const links = Array.from({ length: 25 }, (_, i) => same(i * length, (i + 1) * length, i * (length + 8)))
    const w = world(links, { loopStart: () => 0, trims: false })
    w.film.old.beat = w.film.new.beat = 4096 / 48000
    w.film.old.boast = w.film.new.boast = 420
    w.film.old.uneven = 80
    w.t.play()
    for (let i = 0; i < 6; i++) {
      expect(w.watch(5200).wrong).toEqual([])
      w.t.again('new', 0)
      expect(w.covered).toEqual({ old: 0, new: 0 })
    }
  })

  it('restarts on a single mapped pair even when one decoder lands much later', () => {
    const w = safari([same(0, 1440, 8)])
    w.t.play()
    ms(2500)
    w.film.old.hop = 310
    const before = [w.seen('old'), w.seen('new')]
    w.t.again('new', 10 / FPS)
    ms(200)
    expect([w.seen('old'), w.seen('new')]).toEqual(before)
    ms(200)
    expect([w.seen('old'), w.seen('new')]).toEqual([18, 10])
    const result = w.watch(2000)
    expect(result.wrong).toEqual([])
    expect(result.apart).toBeLessThan(0.05)
  })

  it('looped back, and played again from further back: joined at once', () => {
    const w = safari(IDENTICAL)
    w.t.scrub('new', at(900))
    w.t.scrubEnd()
    ms(500)
    w.t.play()
    ms(3000)
    w.t.again('new', at(100))
    ms(100)
    expect(joins(w, 'old') < 2000).toBe(true)
    w.t.scrub('new', at(20))
    w.t.scrubEnd()
    ms(100)
    expect(joins(w, 'old') < 2000).toBe(true)
    expect(w.watch(3000).wrong).toEqual([])
  })

  it('L pressed again as it plays: together again at the new speed', () => {
    const w = safari(IDENTICAL)
    w.t.forward()
    ms(3000)
    w.t.forward()
    ms(3000)
    expect([w.film.new.playbackRate, w.film.old.playbackRate, w.covered.old]).toEqual([2, 2, null])
    expect(w.watch(4000).wrong).toEqual([])
  })
})

describe('independent', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('the controls move only the cut last selected', () => {
    const w = world([same(0, 1440, 100)])
    w.t.setGang(false)
    w.t.select('old')
    w.t.play()
    vi.advanceTimersByTime(1000)
    expect([w.film.old.paused, w.film.new.paused]).toEqual([false, true])
    expect(w.frame('new')).toBe(0)
    w.t.select('new')
    expect(w.state().playing).toBe(false)
    w.t.step(3)
    vi.advanceTimersByTime(300)
    expect(w.frame('new')).toBe(3)
    expect(w.film.old.paused).toBe(false)
    w.t.back()
    vi.advanceTimersByTime(100)
    expect(w.film.old.paused).toBe(false)
  })

  it('both dragged at once, each goes back to what it was doing', () => {
    for (const going of ['old', 'new'] as const) {
      const other = going === 'old' ? 'new' : 'old'
      for (const selected of ['old', 'new'] as const) {
        const w = world([same(0, 1440, 0)])
        w.t.setGang(false)
        w.t.select(going)
        w.t.forward()
        w.t.forward()
        w.t.select(selected)
        vi.advanceTimersByTime(1500)
        // The middle of the map: the lanes in either order, moved several times.
        for (let i = 0; i < 5; i++) {
          w.t.scrub('old', at(200 + i), false)
          w.t.scrub('new', at(300 + i), false)
          vi.advanceTimersByTime(30)
        }
        expect([w.film.old.paused, w.film.new.paused]).toEqual([true, true])
        vi.advanceTimersByTime(500)
        w.t.scrubEnd()
        vi.advanceTimersByTime(1500)
        expect([w.film[going].paused, w.film[other].paused, w.film[going].playbackRate]).toEqual([false, true, 2])
        expect(w.frame(other)).toBe(other === 'old' ? 204 : 304)
        expect(w.state().active).toBe(selected)
      }
    }
  })

  it('one dragged alone leaves the other as it was', () => {
    const w = world([same(0, 1440, 0)])
    w.t.setGang(false)
    w.t.select('old')
    w.t.play()
    vi.advanceTimersByTime(1000)
    w.t.scrub('new', at(300))
    w.t.scrubEnd()
    vi.advanceTimersByTime(500)
    expect([w.film.old.paused, w.film.new.paused, w.state().active]).toEqual([false, true, 'new'])
  })

  it('ganged again, the other cut comes to the selected one', () => {
    const links = [same(0, 100, 0), same(100, 1400, 108)]
    const w = world(links)
    w.t.setGang(false)
    w.t.select('old')
    w.t.step(200)
    vi.advanceTimersByTime(300)
    expect(w.frame('new')).toBe(0)
    w.t.setGang(true)
    vi.advanceTimersByTime(300)
    expect([w.frame('old'), w.frame('new')]).toEqual([200, 192])
    // And while it plays.
    w.t.setGang(false)
    w.t.play()
    vi.advanceTimersByTime(2000)
    w.t.setGang(true)
    vi.advanceTimersByTime(2500)
    expect(w.watch(2000, 'old').wrong).toEqual([])
    expect(w.frame('old') - w.frame('new')).toBe(8)
  })

  it('let go while playing, both play on', () => {
    const w = world([same(0, 1440, 0)])
    w.t.play()
    vi.advanceTimersByTime(2000)
    w.t.setGang(false)
    vi.advanceTimersByTime(500)
    expect([w.film.old.paused, w.film.new.paused]).toEqual([false, false])
    w.t.pause()
    expect([w.film.old.paused, w.film.new.paused]).toEqual([false, true])
  })
})
