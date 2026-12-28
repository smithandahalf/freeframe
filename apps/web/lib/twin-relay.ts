/**
 * Players taking turns (fork): the cut that
 * follows in Picture changes has a few players of its own film. Each is given
 * the next stretch that goes with the leader, is running on it, hidden and
 * silent, before the edit comes, and is shown as the edit does. The leader is
 * never touched.
 *
 * What's never done: a player is shown only once it has drawn a picture of its
 * own stretch, and is covered by a still of its last one before it can draw the
 * next. Between the two the last matching picture stays: a frame or two.
 *
 * Getting one going takes some 0.8 s in Safari's engine (a seek, the wait for
 * the sound output's beat, and until its clock can be believed: lib/
 * twin-transport), so a stretch is begun that much before it's needed, from the
 * film that comes before it.
 */
import { linkEnd, linkStart, other, type Link, type Which } from '@/lib/twin-links'
import { canFollowFrames, cancelFrame, requestFrame } from '@/lib/video-frames'

export interface RelayEnv {
  /** The follower's players; the first is the pane's own. */
  decks: () => HTMLVideoElement[]
  /** The leader's player, and each cut's frames and times. */
  leader: () => { video: HTMLVideoElement; fps: number } | null
  fps: () => number
  /** Record frame at a time of the leader's, of the follower's; and back. */
  leadAt: (t: number) => number
  leadTime: (f: number) => number
  at: (t: number) => number
  time: (f: number) => number
  links: () => Link[]
  lead: () => Which
  rate: () => number
  /** Starts fall on the beat of the sound output; its length, s, or 0. */
  beat: () => number
  /** This player was given no sound: in Safari's engine it then starts at
   *  once, on no beat, and its clock can be believed from the first. */
  free?: (i: number) => boolean
  /** This player on screen (null: what's there stays under its still). */
  front: (i: number) => void
  grab: (t: number) => void
  /** The leader's last frame of a match, for where there's none: the
   *  follower's frame that stays up. */
  still: (on: boolean) => void
  told?: (what: string) => void
}

interface Stretch {
  link: Link
  /** Leader's frames [a, b), and the follower's first for them. */
  a: number
  b: number
  f: number
}

interface Deck {
  on: Stretch | null
  step: 'idle' | 'seek' | 'ready' | 'run' | 'held'
  /** Put at this frame, to be right when the leader's at this time, s. */
  x: number
  t: number
  since: number
  known: boolean
  ok: boolean
  /** Frame last heard drawn. */
  drawn: number
  cb: number
  was: number
  same: number
  top: number
  /** Being brought into step by its speed until then, ms; and how often. */
  trim: number
  trims: number
  /** Put so as to start on the beat, which was known. */
  beaten: boolean
  /** Its picture has come up with the leader's. */
  agreed: boolean
  /** Started with the leader, at Play. */
  first: boolean
  /** On screen, and its pictures not going with the leader's, since, ms. */
  astray: number
}

/** Verified this long before it's wanted, s. */
const AHEAD = 0.2
/** Stretches coming within this are given players, s. */
const HORIZON = 4
const TRUE_MS = 450
/** A player without sound has its clock going before its picture is with it:
 *  first taken to be this long, s, then learnt; and this much on top. */
const PICTURE = 0.3
const SPARE_S = 0.15
const ASTRAY_MS = 150
/** Fewer frames than this can't be shown as it plays: a picture has to be drawn
 *  before it's put up, and be covered before its last goes. No player is kept
 *  from what follows for them; the last picture stays. (Stopped on one, it's
 *  shown exactly, by the pane's own player.) */
const fewest = (fps: number) => 1.2 + 0.07 * fps
const SHUN_MS = 3000
/** A still is taken this often as it plays: should the page stand through the
 *  edit, the one that goes up is no older. */
const PASSING_MS = 120
/** On a machine that can't keep so many players in step, their pictures are out
 *  by more than a frame much of the time: seen over this long, ms, and by this
 *  share of it, taking turns is given up for the plain way, which is exact. */
const TIRED_MS = 2000
const TIRED = 0.3
const STEADY_MS = 140
/** Its clock can take longer to come back to the truth: a start on the beat is
 *  a whole number of beats out, or none, and until it reads so it isn't there
 *  yet. Not waited for beyond this. */
const SETTLED_MS = 1500
const ON_BEAT = 0.04
/** Out by less than this, s, a player is brought in by its speed where that
 *  costs nothing (not in Safari's engine, which freezes at every change, but
 *  for one without sound). */
const TRIM = 0.12
const BY = 0.25
/** ...and one that is hidden, and without sound, by less than this, frames. */
const FINE = 0.4

export function makeRelay(env: RelayEnv) {
  let decks: Deck[] = []
  let on = false
  /** The player on screen, and whether a still is over it. */
  let front = 0
  let still = false
  /** What was learnt of these players, s. */
  let seek = 0.15
  let start = 0
  /** ...and of those without sound (2 to 33 ms on the Mac Studio). */
  let quick = 0.012
  let picture = PICTURE
  /** What a change of speed and back costs, s. */
  const turn = { heard: 0.04, free: 0 }
  /** A leader's time on the beat, s. */
  let onBeat: number | null = null
  /** Starts foreseen exactly, in a row. */
  let hits = 0
  /** What a start takes was right once; and the last miss, in beats. One miss
   *  after that can be a page held up, and changes nothing by itself. */
  let sure = false
  let miss = 0
  /** How often of late a start was missed, 0 to 1. */
  let rough = 0
  /** Stretches given up on, so they aren't tried for ever. */
  let missed = new Set<Link>()
  let wantedSince = 0
  /** Players whose pictures went astray, and when, ms: others first. */
  let shunned: number[] = []
  let out = 0
  let watched = 0
  /** One waits, put for a start from here, s; and nothing has been shown yet. */
  let cued: number | null = null
  let blank = false
  /** The leader's clock at the last refresh, and for how many it's stood. */
  let clock = NaN
  let stood = 0
  let stalled = false
  /** It has been seen to move since it was started. */
  let moved = false
  let began = -Infinity

  const fresh = (): Deck => ({ on: null, step: 'idle', x: 0, t: 0, since: 0, known: false, ok: false, drawn: -Infinity, cb: 0, was: NaN, same: 0, top: -Infinity, trim: 0, trims: 0, beaten: false, agreed: false, first: false, astray: 0 })
  const videos = () => env.decks()
  const isFree = (i: number) => env.free?.(i) ?? false
  const beatOf = (i: number) => (isFree(i) ? 0 : env.beat())
  const startOf = (i: number) => (isFree(i) ? quick : start)
  const running = (v: HTMLVideoElement) => !v.paused && !v.seeking
  const ready = (v: HTMLVideoElement) => !v.seeking && v.readyState >= 3

  const stretch = (l: Link): Stretch => {
    const by = env.lead()
    const it = other(by)
    const n = Math.min(linkEnd(l, by) - linkStart(l, by), linkEnd(l, it) - linkStart(l, it))
    return { link: l, a: linkStart(l, by), b: linkStart(l, by) + n, f: linkStart(l, it) }
  }
  /** Those the leader is in or comes to soon, in order. */
  const coming = (fL: number, until = Infinity): Stretch[] => {
    const far = fL + HORIZON * env.rate() * (env.leader()?.fps ?? 24)
    const out: Stretch[] = []
    for (const l of env.links()) {
      const s = stretch(l)
      if (s.b > fL && s.a < far && s.a < until && s.b - s.a >= fewest(env.fps())) out.push(s)
    }
    return out.sort((p, q) => p.a - q.a).slice(0, 8)
  }

  const drop = (i: number) => {
    const d = decks[i]
    const v = videos()[i]
    if (v) {
      if (d.cb) cancelFrame(v, d.cb)
      if (!v.paused) v.pause()
    }
    decks[i] = fresh()
  }
  const watch = (i: number) => {
    const v = videos()[i]
    const d = decks[i]
    if (!v || !canFollowFrames(v)) return
    const seen = (_n: number, meta: { mediaTime: number }) => {
      if (decks[i] !== d || d.step !== 'run') return
      if (Math.abs(meta.mediaTime - v.currentTime) < 0.4) d.drawn = Math.floor(env.at(meta.mediaTime + 0.5 / env.fps()) + 1e-6)
      d.cb = requestFrame(v, seen)
    }
    d.cb = requestFrame(v, seen)
  }

  /** The leader's own pictures, as it says it draws them. */
  let ofLead = -Infinity
  let leadCb = 0
  let leadOf: HTMLVideoElement | null = null
  const watchLead = () => {
    const L = env.leader()
    if (!L || leadOf === L.video || !canFollowFrames(L.video)) return
    unwatchLead()
    const v = L.video
    leadOf = v
    const seen = (_n: number, meta: { mediaTime: number }) => {
      if (leadOf !== v) return
      ofLead = Math.floor(env.leadAt(meta.mediaTime + 0.5 / L.fps) + 1e-6)
      leadCb = requestFrame(v, seen)
    }
    leadCb = requestFrame(v, seen)
  }
  const unwatchLead = () => {
    if (leadOf && leadCb) cancelFrame(leadOf, leadCb)
    leadOf = null
    leadCb = 0
    ofLead = -Infinity
  }
  /** What it draws goes with what the leader draws: pictures, not clocks,
   *  which can each be out for a while. */
  const agrees = (d: Deck, s: Stretch) => {
    if (!leadOf) return true
    return Math.abs(d.drawn - s.f - (ofLead - s.a)) <= Math.max(1, 0.035 * env.fps())
  }

  /** Puts a player where it will be right, going, by the time it's wanted. */
  const give = (i: number, s: Stretch, at: number, first = false, from?: number): boolean => {
    const v = videos()[i]
    const L = env.leader()
    if (!v || !L) return false
    const rate = env.rate()
    const beat = beatOf(i)
    const now = from ?? L.video.currentTime
    const start = startOf(i)
    const need = isFree(i) ? picture + SPARE_S : (beat ? TRUE_MS / 1000 : STEADY_MS / 1000) + AHEAD + (rough > 0.12 ? seek + start + TRUE_MS / 1000 : 0)
    let t = Math.max(now + (seek + start + 0.02) * rate, env.leadTime(s.a) - need * rate)
    // There may not be that much film before it.
    const head = env.leadTime(s.a) + (env.at(0) - s.f) / L.fps
    t = Math.max(t, head)
    if (first) t = now + beat * rate
    else if (beat && onBeat !== null) t = onBeat + Math.ceil((t - onBeat) / (beat * rate) - 1e-6) * beat * rate
    const x = s.f + env.leadAt(t) - s.a
    if (x > s.f + (s.b - s.a) - 3) return false
    if (decks[i].cb) cancelFrame(v, decks[i].cb)
    decks[i] = { ...fresh(), on: s, step: 'seek', x, t, since: at, beaten: first || onBeat !== null, first }
    if (!v.paused) v.pause()
    v.muted = true
    const base = (rate * L.fps) / env.fps()
    if (Math.abs(v.playbackRate - base) > 1e-4) v.playbackRate = base
    // (Put there already, before the loop went round: no need to go again.)
    const to = Math.max(0, env.time(x))
    if (!first || Math.abs(v.currentTime - to) > 1.5e-3) v.currentTime = to
    env.told?.(`deck ${i} for ${s.a}-${s.b} to ${x.toFixed(2)}, wanted in ${((env.leadTime(s.a) - now) * 1000).toFixed(0)} ms`)
    return true
  }

  const go = (i: number, at: number) => {
    const d = decks[i]
    d.step = 'run'
    d.since = at
    watch(i)
    void videos()[i]?.play().catch(() => {})
  }

  const advance = (i: number, at: number, fL: number) => {
    const d = decks[i]
    const v = videos()[i]
    const L = env.leader()
    if (!v || !L || !d.on) return
    const rate = env.rate()
    const beat = beatOf(i)
    const now = L.video.currentTime
    if (d.step === 'seek') {
      if (v.seeking) return
      const s = Math.min(1, (at - d.since) / 1000)
      seek = s > seek ? s : seek + 0.15 * (s - seek)
      d.step = 'ready'
    }
    if (d.step === 'ready') {
      const by = startOf(i)
      if (!ready(v) || now + by * rate < d.t) return
      if (now + by * rate > d.t + (beat ? 0.4 * beat : 0.06) * rate) {
        // Late for where it was put: put further on.
        if (!give(i, d.on, at)) {
          missed.add(d.on.link)
          drop(i)
        }
        return
      }
      go(i, at)
      return
    }
    if (d.step !== 'run' || d.known) return
    if (d.trim) {
      if (at < d.trim) return
      v.playbackRate = (rate * L.fps) / env.fps()
      d.trim = 0
      d.since = at
      d.same = 0
      d.was = NaN
    }
    const fD = env.at(v.currentTime)
    const off = fD - (d.on.f + fL - d.on.a)
    const beatF = beat * env.fps() * rate
    const took = at - d.since
    // (Without a beat to start on, a start is as exact as a refresh.)
    const near = beat ? 0.6 : Math.max(0.6, (isFree(i) ? 0.022 : 0.018) * env.fps())
    d.same = Math.abs(off - d.was) < (beat ? 0.05 : 0.1) && fD > d.x + 0.5 ? d.same + 1 : 0
    d.was = off
    // Foreseen exactly time after time: good as soon as it's going (its clock a
    // beat ahead of itself at first, as Safari's is).
    if (hits >= 2 && d.same >= 2 && (Math.abs(off) < near || (beat > 0 && Math.abs(off - beatF) < 0.6))) d.ok = true
    if (beat) {
      if (d.same < 3) return
      d.top = Math.max(d.top, off)
      if (off > d.top - 0.6 * beatF && took < TRUE_MS) return
      if (d.beaten && Math.abs(off / beatF - Math.round(off / beatF)) > ON_BEAT && took < SETTLED_MS && off > -0.5 * beatF) {
        // (It only ever reads ahead: one already behind is a miss. Meanwhile,
        // what's within a frame can be seen.)
        d.ok = Math.abs(off) < near
        return
      }
    } else if (took < (d.trims ? 70 : STEADY_MS) || d.same < 2) return
    d.known = true
    const early = off / (env.fps() * rate)
    env.told?.(`deck ${i} ${d.on.a}-${d.on.b}: off ${off.toFixed(2)}, seek ${seek.toFixed(3)} start ${start.toFixed(3)}`)
    if (beat) {
      const beats = Math.round(early / beat)
      // (Not from where the beat itself was guessed.)
      if (Math.abs(early / beat - beats) < 0.25) {
        if (beats && !d.first && (!sure || Math.sign(miss) === Math.sign(beats))) {
          start = Math.min(0.9, Math.max(0, start - (beats - Math.sign(beats) / 2) * beat))
          miss = 0
        } else if (!d.first) miss = beats
        if (!beats && !d.first) sure = true
      }
      const was = onBeat
      onBeat = now - (fD - d.x) / L.fps
      const by = was === null ? 0.5 : (onBeat - was) / (beat * rate)
      if (Math.abs(by - Math.round(by)) > 0.08) {
        // The beat isn't where it was thought to be: those waiting to start
        // are put right for it.
        decks.forEach((o, k) => {
          if (k !== i && o.on && (o.step === 'seek' || o.step === 'ready') && !give(k, o.on, at)) drop(k)
        })
      }
    } else if (isFree(i) && !d.trims) quick = Math.min(0.1, Math.max(0, quick - 0.4 * early))
    else if (!d.trims) start = Math.min(0.6, Math.max(-0.1, start - 0.7 * early))
    const kind = isFree(i) && env.beat() ? 'free' : 'heard'
    if (d.trims) turn[kind] = Math.min(0.25, Math.max(0, turn[kind] - 0.7 * early))
    d.ok = Math.abs(off) < near
    // One without sound that's a part of a frame out is brought in while it's
    // hidden and there's time: it would stay out for the whole of its stretch.
    const finer = isFree(i) && d.ok && Math.abs(off) > FINE && d.trims < 2 && (d.on.a - fL) / (L.fps * rate) > Math.abs(early) / BY + 0.2
    if ((finer || (!d.ok && (!env.beat() || isFree(i)))) && Math.abs(early) < TRIM && d.trims < 3 && (still || i !== front)) {
      d.ok = false
      d.known = false
      d.trims++
      d.trim = at + (Math.max(0.01, Math.abs(early) - Math.sign(early) * turn[kind]) / BY) * 1000
      v.playbackRate = ((rate * L.fps) / env.fps()) * (1 - Math.sign(early) * BY)
      return
    }
    if (sure) rough += 0.25 * ((d.ok ? 0 : 1) - rough)
    if (d.ok) hits++
    else {
      hits = 0
      if (i === front && !still) {
        take(v.currentTime)
        cover()
      }
      if (!give(i, d.on, at)) {
        missed.add(d.on.link)
        drop(i)
      }
    }
  }

  /** A copy of what's on screen; and which frame it is. */
  let up = -1
  let took = 0
  const take = (t: number, at = 0) => {
    took = at
    up = Math.floor(env.at(t) + 1e-6)
    env.grab(t)
  }
  const cover = () => {
    if (still) return
    still = true
    env.still(true)
  }

  return {
    /** Ready for use: more than the pane's own, each with its film. */
    can: () => videos().length > 1 && videos().every((v) => v.readyState >= 1 && !v.error),
    on: () => on,
    /** The leader has just been started; the follower's own player is paused on
     *  the picture that goes with it, and is on screen. */
    begin: (at: number, startsIn: number, under = false) => {
      on = true
      began = at
      if (!start) start = startsIn
      const L = env.leader()
      const from = L?.video.currentTime ?? 0
      const waiting = cued !== null && Math.abs(cued - from) < 1e-3 && decks[1]?.on && ready2(videos()[1]) && ready(videos()[1]) ? decks[1] : null
      cued = null
      decks = videos().map((_v, i) => (i === 1 && waiting ? waiting : fresh()))
      moved = false
      clock = from
      if (!under) front = 0
      still = under
      stalled = false
      blank = false
      missed = new Set()
      wantedSince = at
      onBeat = from
      if (!under) decks[0].step = 'held'
      if (waiting) go(1, at)
    },
    /** Stopped, and settled: one is put where it has to be to start with the
     *  leader (the second to start comes a beat after the first). Or, on the way
     *  up to the leader's frame `up`, the one that goes with it there. */
    cue: (at: number, up?: number) => {
      const L = env.leader()
      if (on || !L || videos().length < 2) return
      decks = videos().map(fresh)
      onBeat = L.video.currentTime
      cued = L.video.currentTime
      const fL = env.leadAt(cued)
      const s = coming(up ?? fL)[0]
      if (s && s.a <= (up ?? fL)) give(1, s, at, true)
    },
    /** Still playing, and soon to start again from `from`, the leader's time:
     *  the one that starts with it goes there now, if it and the pane's own
     *  are doing nothing. */
    preset: (from: number, at: number) => {
      const idle = (i: number) => !!videos()[i] && i !== front && decks[i]?.step === 'idle'
      if (!on || still || !idle(0) || !idle(1) || isFree(1)) return false
      const fL = env.leadAt(from)
      const s = coming(fL)[0]
      if (s && s.a <= fL) {
        give(1, s, at, true, from)
        // It isn't one of these turns'.
        decks[1] = { ...fresh(), step: 'held' }
      }
      return true
    },
    cued: () => {
      const L = env.leader()
      return !L || (cued !== null && Math.abs(cued - L.video.currentTime) < 1e-3)
    },
    /** The one put ready has its film and its place, or there's none to wait for. */
    set: () => !decks[1]?.on || ready(videos()[1]),
    /** The leader was playing already. */
    join: (at: number, startsIn: number, hold: number) => {
      on = true
      cued = null
      moved = false
      clock = NaN
      blank = true
      if (!start) start = startsIn
      decks = videos().map(fresh)
      still = false
      missed = new Set()
      wantedSince = at
      onBeat = env.leader()?.video.currentTime ?? null
      const v = videos()[front]
      if (v) take(v.currentTime)
      cover()
      // On what goes with the leader here, until one is going.
      if (v && v.readyState >= 1) {
        decks[front].step = 'held'
        v.currentTime = env.time(hold + 0.5)
      }
    },
    tick: (at: number, dt: number, sooner: number, until = Infinity, up = -Infinity) => {
      const L = env.leader()
      if (!on || !L) return
      watchLead()
      const vs = videos()
      while (decks.length < vs.length) decks.push(fresh())
      // The leader stands (it has to load): so does the picture that goes with
      // it, at once, rather than run on ahead. As it goes on they come again.
      stood = L.video.currentTime === clock ? stood + 1 : 0
      if (!stood && !Number.isNaN(clock)) moved = true
      clock = L.video.currentTime
      // (Just after a start Safari's clock stands for a beat by itself, as it
      // comes back to the truth.)
      const enough = env.beat() > 0 && at - began < SETTLED_MS ? 12 : L.video.readyState < 3 ? 1 : 4
      if (moved && stood >= enough) {
        if (!stalled) env.told?.(`the leader stands (${stood} refreshes, ready ${L.video.readyState})`)
        const v = vs[front]
        if (v && !still && !v.paused) {
          v.pause()
          take(v.currentTime)
          cover()
        }
        decks.forEach((d, i) => {
          if (i !== front && d.step !== 'held' && d.on) drop(i)
        })
        wantedSince = 0
        hits = 0
        stalled = true
        return
      }
      if (stalled) {
        stalled = false
        onBeat = null
        if (decks[front].step === 'run') drop(front)
      }
      const fL = env.leadAt(L.video.currentTime)
      // (On the way up to a pair, nothing before it is seen.)
      const next = coming(Math.max(fL, up), until)
      const here = next[0] && next[0].a <= fL ? next[0] : null
      if (!here) wantedSince = 0
      else if (!wantedSince && (still || decks[front]?.step === 'held')) wantedSince = at
      const seenF = 1.3 * dt * env.rate() * env.fps() + sooner

      // What's on screen: its last picture is copied as it comes, and goes up
      // before the player can draw the one after.
      const f = decks[front]
      const vf = vs[front]
      if (f && vf && !still && f.step === 'run' && f.on) {
        const left = Math.min(f.on.f + (f.on.b - f.on.a) - env.at(vf.currentTime), f.on.b - fL)
        // (Chrome can have the next picture up a frame before its clock says.)
        const lead = env.beat() ? seenF : 1 + seenF
        if (left > 0 && (left < 2 + lead || at - took > PASSING_MS)) take(vf.currentTime, at)
        if (left < lead) {
          cover()
          wantedSince = at
          if (!next.some((s) => s.a <= f.on!.b + 1 && s.link !== f.on!.link)) {
            // Nothing follows at once: it waits on its last picture itself.
            const last = f.on.f + (f.on.b - f.on.a) - 1
            vf.pause()
            f.step = 'held'
            f.ok = false
            f.since = 0
            vf.currentTime = env.time(last + 0.5)
          }
        }
      }
      if (f && !still && f.step === 'run' && f.on && f.on.b > fL && f.on.a < fL && Number.isFinite(f.drawn) && Number.isFinite(ofLead)) {
        const by = Math.abs(f.drawn - f.on.f - (ofLead - f.on.a))
        out += Math.min(1, (dt * 1000) / TIRED_MS) * ((by > 1 ? 1 : 0) - out)
        watched += dt * 1000
      }
      // On screen, but its pictures have stopped, or gone astray: the last
      // one stays, as a still, and another player is found.
      if (f && vf && !still && f.step === 'run' && f.on && f.on.b > fL && Number.isFinite(f.drawn) && !agrees(f, f.on)) {
        f.astray ||= at
        if (at - f.astray > ASTRAY_MS) {
          env.told?.(`deck ${front} astray on ${f.on.a}-${f.on.b}: draws ${f.drawn}`)
          take(vf.currentTime)
          cover()
          wantedSince = f.astray
          shunned[front] = at
          // (Time and again, it's the machine; once isn't.)
          out += (TIRED / 2) * (1 - out)
          watched += TIRED_MS / 3
          drop(front)
        }
      } else if (f) f.astray = 0
      // Holding by itself: its still can come off once it's there and drawn.
      if (f && vf && f.step === 'held' && still && !vf.seeking && vf.readyState >= 2 && ++f.since > 4) {
        still = false
        blank = false
        env.still(false)
      }

      for (let i = 0; i < vs.length; i++) {
        const d = decks[i]
        if (d.on && d.step !== 'held' && d.on.b <= fL && (i !== front || still)) drop(i)
        else advance(i, at, fL)
        const e = decks[i]
        if (e.on && e.step === 'run' && isFree(i) && !e.agreed && e.known && Number.isFinite(e.drawn) && agrees(e, e.on)) {
          e.agreed = true
          const took = Math.min(0.8, (at - e.since) / 1000)
          picture = took > picture ? took : picture + 0.2 * (took - picture)
          env.told?.(`deck ${i}'s picture with it after ${Math.round(took * 1000)} ms`)
        }
      }
      // Each stretch that's coming to a player that's free. (Where there are
      // some without sound, only they: the others are for Play, and for rest.)
      const silent = env.beat() > 0 && vs.some((_v, i) => isFree(i) && ready2(vs[i]))
      for (const s of next) {
        if (missed.has(s.link) || decks.some((d) => d.on?.link === s.link && d.step !== 'held')) continue
        const can = decks.flatMap((d, i) => (d.step === 'idle' && (!silent || isFree(i)) && ready2(vs[i]) && (i !== front || still) ? [i] : []))
        const i = can.find((k) => !(at - shunned[k] < SHUN_MS)) ?? can[0] ?? -1
        if (i < 0) break
        if (!give(i, s, at)) missed.add(s.link)
      }

      // Shown once it has drawn a picture of its stretch, never before.
      if (here && (still || f?.step === 'held')) {
        const i = decks.findIndex((d) => d.on?.link === here.link && d.step === 'run' && d.ok)
        const d = decks[i]
        const v = vs[i]
        if (d && v && running(v)) {
          const fD = env.at(v.currentTime)
          const margin = Math.max(0.5, 0.022 * env.fps())
          const drew = canFollowFrames(v) ? (d.drawn >= here.f && fD >= here.f + margin) || (fD >= here.f + Math.max(3, 0.12 * env.fps()) && d.known) : fD >= here.f + Math.max(1.5, 0.05 * env.fps())
          const left = here.f + (here.b - here.a) - fD
          // (Not one that has just been covered at its end.)
          if (drew && agrees(d, here) && left > (env.beat() ? 1 : 3) + seenF) {
            const old = front
            front = i
            env.front(i)
            // (Its own from the start: never one of the stretch before.)
            take(v.currentTime, at)
            if (still) {
              still = false
              env.still(false)
            }
            // (Given another stretch meanwhile, under the still: it goes on with it.)
            const was = decks[old]
            if (old !== i && was && !(was.on && was.on.link !== here.link && was.on.b > fL && was.step !== 'held')) drop(old)
            blank = false
            env.told?.(`shown deck ${i} ${here.a}-${here.b}, ${(fL - here.a).toFixed(1)} f in, ${wantedSince ? Math.round(at - wantedSince) : 0} ms held`)
            wantedSince = 0
          }
        }
      }
    },
    /** How long the leader has been in a stretch with nothing of it up, ms. */
    late: (at: number) => {
      const L = env.leader()
      if (!wantedSince || !L) return 0
      const fL = env.leadAt(L.video.currentTime)
      const s = coming(fL)[0]
      // (At its very end the last picture is up already, and what's left of it
      // isn't worth a wait.)
      if (!s || s.a > fL || s.b - fL < Math.max(4, 0.15 * L.fps)) return 0
      return Math.min(at - wantedSince, ((fL - s.a) / (L.fps * env.rate())) * 1000)
    },
    /** ...and whether one is on its way: going, and only to be made sure of. */
    near: () => {
      const L = env.leader()
      const fL = L ? env.leadAt(L.video.currentTime) : 0
      return decks.some((d) => d.step === 'run' && !!d.on && d.on.a <= fL && d.on.b > fL)
    },
    /** ...and right: it's shown as soon as its picture has come. */
    sure: () => {
      const L = env.leader()
      const fL = L ? env.leadAt(L.video.currentTime) : 0
      return decks.some((d) => d.step === 'run' && d.ok && !!d.on && d.on.a <= fL && d.on.b > fL && (!leadOf || (Number.isFinite(d.drawn) && agrees(d, d.on))))
    },
    /** From now on what's up is seen: a wait is counted from here, and the
     *  stills are its own again. */
    seen: (at: number) => {
      if (wantedSince) wantedSince = at
      const v = videos()[front]
      if (!still && v && decks[front]?.step === 'run') take(v.currentTime, at)
    },
    covered: () => still || front !== 0,
    /** Too many players for this machine to keep in step. */
    tired: () => watched > TIRED_MS && out > TIRED,
    /** The frame on the still, or -1: by what the player said it drew, as
     *  Chrome's can be a frame or two ahead of its clock. */
    up: () => (still ? (stalled ? Math.max(up, decks[front]?.drawn ?? -1) : up) : -1),
    /** Something moving is up. */
    live: () => on && !still && decks[front]?.step === 'run',
    /** What's up goes with the leader's picture: the same one, as each says it
     *  drew it; or, where nothing goes with it, the last that did. */
    paired: () => {
      const L = env.leader()
      if (!on || !L || blank || stalled) return false
      const fL = env.leadAt(L.video.currentTime)
      if (!env.links().some((l) => { const s = stretch(l); return s.a <= fL && s.b > fL })) return still || decks[front]?.step === 'held'
      const d = decks[front]
      return !still && d?.step === 'run' && !!d.on && d.on.a <= fL && d.on.b > fL && d.drawn - d.on.f === ofLead - d.on.a
    },
    blank: () => on && blank,
    /** All stopped as they are. What's on screen stays there. */
    stop: () => {
      cued = null
      if (!on) return
      on = false
      unwatchLead()
      const vs = videos()
      decks.forEach((d, i) => {
        const v = vs[i]
        if (!v) return
        if (d.cb) cancelFrame(v, d.cb)
        if (!v.paused) v.pause()
      })
      decks = []
    },
    /** The pane's own player is where it should be, and drawn. */
    own: () => {
      front = 0
      still = false
      env.front(0)
    },
  }
}

/** It has film enough to be put somewhere. */
function ready2(v: HTMLVideoElement | undefined) {
  return !!v && v.readyState >= 1 && !v.error
}

export type Relay = ReturnType<typeof makeRelay>
