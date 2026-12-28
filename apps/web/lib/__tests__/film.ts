/** A simulated player, for the tests of the two players' transport (fork). */
export const beats = new Set<number>()
/** A player as the engines behave: it takes a while to seek and to get going. */
export class Film {
  currentSrc = 'film'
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
    if (!this.beat || this.silent) return from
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
  addEventListener() {}
  removeEventListener() {}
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
  /** ...and up to this long over coming back from it, ms, now more, now less. */
  settles = 0
  /** ...and up to this much longer to get going, ms: a page held up. */
  slow = 0
  /** Its sound track is off: it starts at once, and its picture comes after. */
  dataset: { silent?: string } = {}
  private went = 0
  get silent() {
    return this.dataset.silent === '1'
  }
  /** Where its picture is, whatever its clock says. */
  private stands = 0
  /** Its picture stops at this time of the film, as one was seen to. */
  stops = Infinity
  /** Its picture is this much behind its clock, s: a machine with too much to do. */
  trails = 0
  get picture() {
    this.run()
    if (this.t > this.stops && !this.paused) return this.stops
    if (this.trails && !this.paused) return Math.max(0, this.t - this.trails)
    if (this.silent && !this.paused && performance.now() < this.went + 190) return this.stands
    return this.t
  }
  private told = 0
  /** What the clock last read: it stands, rather than go back, as it comes back
   *  to the truth. */
  waits = false
  private read = -1
  get currentTime() {
    const t = this.reading()
    if (this.waits && !this.paused && this.boast && !this.silent && t < this.read && this.read - t <= this.beat * 1.01) return this.read
    return (this.read = t)
  }
  private reading() {
    this.run()
    const now = performance.now()
    if (this.silent) return this.t
    if (this.boast && !this.paused && now < this.told && now > this.from - this.beat * 1000) {
      return this.t + (Math.min(now - this.from + this.beat * 1000, this.beat * 1000) / 1000) * this.speed
    }
    const over = this.settles * ((this.plays * 0.618) % 1)
    if (this.boast && !this.paused && now >= this.told && now < this.told + over) {
      return this.t + this.beat * (1 - (now - this.told) / over) * this.speed
    }
    return this.t
  }
  /** A time asked for comes back a hair less, as the browsers' does. */
  short = 0
  set currentTime(t: number) {
    this.run()
    this.read = -1
    this.t = t - this.short
    this.ended = false
    this.moving = true
    this.seeks++
    this.land = performance.now() + this.hop + (this.uneven ? (this.seeks * 37) % this.uneven : 0)
    this.from = this.paused ? this.land : this.go(this.land + this.lag)
  }
  volume = 1
  play() {
    this.run()
    if (this.paused) {
      this.plays++
      this.told = performance.now() + this.boast
      this.from = this.go(Math.max(performance.now(), this.land) + (this.silent ? 3 + 30 * ((this.plays * 0.618) % 1) : this.lag) + (this.silent ? 0 : this.slow) * ((this.plays * 0.382) % 1))
      this.went = performance.now()
      this.stands = this.t
    }
    this.paused = false
    return Promise.resolve()
  }
  pause() {
    this.run()
    this.paused = true
  }
  /** Frames drawn are told of a refresh late, as Safari's engine does; on only
   *  with `tells`, the film's frames per second. */
  tells = 0
  private asks = new Map<number, (n: number, m: { mediaTime: number }) => void>()
  private asked = 0
  private shown = -1
  listen() {
    const look = () => {
      this.run()
      const f = Math.floor(this.picture * this.tells + 1e-6)
      if (f !== this.shown && !this.moving) {
        const due = [...this.asks.values()]
        this.asks.clear()
        const t = this.shown / this.tells
        if (this.shown >= 0) for (const cb of due) cb(performance.now(), { mediaTime: t })
        else for (const cb of due) this.asks.set(++this.asked, cb)
        this.shown = f
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
    Object.assign(this, {
      requestVideoFrameCallback: (cb: (n: number, m: { mediaTime: number }) => void) => {
        this.asks.set(++this.asked, cb)
        return this.asked
      },
      cancelVideoFrameCallback: (id: number) => this.asks.delete(id),
    })
  }
}
