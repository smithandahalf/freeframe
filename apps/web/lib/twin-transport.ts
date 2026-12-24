/* eslint-disable */
// @ts-nocheck
/**
 * The transport of Picture changes' two players (fork).
 *
 * Ganged, one cut leads and the other shows the same picture, by the change
 * map (lib/twin-links): the two timecodes part where the edit has. The one
 * that leads is never touched: it plays as it would alone, sound and all. The
 * other
 *
 * - starts with it, once both have their picture;
 * - is kept with it by playing a shade faster or slower, on whichever side is
 *   silent. Nothing seeks while the picture carries on in both;
 * - where its picture carries on somewhere else in its cut, keeps its last
 *   matching picture up (a still over the player) while it moves there, and
 *   comes back on the right frame, moving;
 * - where it has nothing to go with, holds its last matching picture, and
 *   it's said on it;
 * - waits if the leader has to load, as the leader waits for it.
 *
 * A pause, a step, a scrub and J all put both on exact frames, together: the
 * next move isn't made until both have landed.
 *
 * Independent, each cut has its own transport, and the controls go to the one
 * last selected.
 *
 * No React in here, and no timers of its own: it looks at each refresh of the
 * screen, only while there's something to do.
 */
import { linkEnd, linkStart, match, nextLink, other, SAME, TOGETHER, type Link, type Match, type Which } from '@/lib/twin-links'
import { isWebKitOnly } from '@/lib/hls-bandwidth'
import { canFollowFrames, requestFrame } from '@/lib/video-frames'

export interface Cut {
  video: HTMLVideoElement
  startFrame: number
  frameOffset: number
  /** Record frames per second of this picture (lib/record-clock). */
  fps: number
  /** The picture's own rate, for a frame's step. */
  pictureFps?: number
}

export interface TwinHost {
  cut: (w: Which) => Cut | null
  muted: (w: Which) => boolean
  /** Take a still of what's on this player's screen, `t` its time, unless the
   *  picture turns out to be from `before` or later: then false, and the one
   *  taken before is kept. Put the last one taken up over the player; and take
   *  it away. */
  grab: (w: Which, t: number, before?: number) => boolean
  cover: (w: Which) => void
  uncover: (w: Which) => void
  changed: (s: TwinState) => void
  /** Small errors are made up by speed (see `keep`); false: only by moving
   *  again, under a still. */
  trims?: () => boolean | undefined
}

export interface TwinState {
  /** What Play and Space would pause: both, or the selected one. */
  playing: boolean
  active: Which
  /** What each shows against the other; 'same' when there's nothing to say. */
  shows: Record<Which, Match['what']>
}

const RATES = [1, 2, 4, 8]
const faster = (r: number) => RATES.find((x) => x > r) ?? RATES[RATES.length - 1]

/** Off by more than this, in frames: brought back. By less than that: right. */
const OFF = 0.3
const RIGHT = 0.06
/** ...and in seconds, for the quicker rates: less than this isn't chased. */
const SLACK = 0.008
/** The most a side's speed is changed to bring it back: silent and visibly
 *  off, silent, and heard (both cuts can't be; one can be the only one). */
const HARD = 0.25
const SOFT = 0.05
/** Under its still, where nobody sees it. */
const HIDDEN = 0.5
const HEARD = 0.02
/** A player starting has got up to speed by now, ms: before that its clock
 *  says little. */
const STEADY_MS = 120
/** Off by more than this, s: moved there, under its still, not played there. */
const LOST = 0.35
/** Not ready for this long, ms, while playing: loading, not a hiccup. */
const LOADING_MS = 150
/** Only so a player that never says it's ready can't stop the other for good. */
const GIVE_UP_MS = 6000
/** The most one step of J makes up for, s (as lib/shuttle). */
const LONGEST = 0.5
/** Refreshes after a paused seek has landed before the still comes off: the
 *  engine says it's there a little before it has drawn it. */
const DRAWN = 3

/** How long a player takes from play() to moving, and to seek, s; learned. */
interface Pace {
  start: number
  seek: number
}

type Follow =
  | { is: 'with'; link: Link }
  /** `spent`: the link it has shown all of, the leader maybe not quite yet. */
  | { is: 'hold'; spent?: Link }
  /** Moving to `at` (a frame of its own cut) in `link`, under its still. */
  | { is: 'jump'; link: Link; at: number; step: 'seek' | 'ready' | 'run'; since: number; drawn: boolean; learnt: boolean }

interface Solo {
  dir: 0 | 1 | -1
  rate: number
  /** J or L has it (not Play): the next L is faster. */
  shuttled: boolean
  last: number
}

export function makeTransport(host: TwinHost) {
  let ganged = true
  let links: Link[] = []
  let mapped = false
  let active: Which = 'new'
  /** Who leads while they play together. */
  let lead: Which = 'new'
  /** The leader was chosen for what it alone has (a removed shot). */
  let chosen = false
  const solo: Record<Which, Solo> = {
    old: { dir: 0, rate: 1, shuttled: false, last: 0 },
    new: { dir: 0, rate: 1, shuttled: false, last: 0 },
  }
  // Where it starts from: Safari's engine is slower to get going.
  const first = (): Pace => ({ start: isWebKitOnly() ? 0.25 : 0.06, seek: 0.1 })
  const pace: Record<Which, Pace> = { old: first(), new: first() }
  /** Ganged: `start` waits for both, then `run`. */
  let phase: 'still' | 'start' | 'run' = 'still'
  let since = 0
  let follow: Follow = { is: 'hold' }
  let trim = 0
  /** Just put back to its own speed: left alone until then, and then looked at. */
  let calm = 0
  let turned = false
  /** Started again in this stretch, so many times. */
  let tries = 0
  const turn: Record<Which, number> = { old: 0, new: 0 }
  let slow: Record<Which, number> = { old: 0, new: 0 }
  const seenAt: Record<Which, number> = { old: -1, new: -1 }
  /** Where each is to go, s; both go once neither is on its way. */
  let want: Partial<Record<Which, number>> = {}
  const covered: Record<Which, boolean> = { old: false, new: false }
  /** Refreshes since a covered, paused player landed. */
  let landed = 0
  /** The time of the picture each last drew, playing, s. */
  const drawnAt: Record<Which, number | null> = { old: null, new: null }
  const following: Record<Which, number> = { old: 0, new: 0 }
  /** To be drawn afresh, even if its clock is there already. */
  const sure: Record<Which, boolean> = { old: false, new: false }
  /** A still has been taken and not put up yet. */
  let grabbed = false
  /** Watching for the last picture of a stretch to be drawn. */
  let edging: { last: number; seen: number } | null = null
  let resume: boolean | null = null
  let raf = 0
  let before = 0
  /** How far apart it gets to look, lately at worst, s. */
  let beat = 0
  let told = ''
  let closed = false

  // ── Frames and times ────────────────────────────────────────────────────
  const cutOf = (w: Which) => {
    const c = host.cut(w)
    return c && (c.video.currentSrc || c.video.readyState > 0) && !c.video.error ? c : null
  }
  /** The record frame at a time, with how far into it. */
  const recAt = (c: Cut, t: number) => c.startFrame - c.frameOffset + t * c.fps + 1e-6
  const now = (c: Cut) => recAt(c, c.video.currentTime)
  /** A record frame's start, s. */
  const clockOf = (c: Cut, f: number) => (f - c.startFrame + c.frameOffset) / c.fps
  /** A record frame's middle, s, inside the film. */
  const middle = (c: Cut, f: number) => clamp(c, (f - c.startFrame + c.frameOffset + 0.5) / c.fps)
  const clamp = (c: Cut, t: number) => {
    const d = c.video.duration
    return Math.max(0, Number.isFinite(d) && d > 0 ? Math.min(t, d - 0.25 / c.fps) : t)
  }
  const atEnd = (v: HTMLVideoElement) => v.ended || (Number.isFinite(v.duration) && v.duration - v.currentTime < 0.3)
  const ready = (v: HTMLVideoElement) => !v.seeking && (v.readyState >= 3 || (v.readyState >= 2 && atEnd(v)))
  /** Where a cut is, or is on its way to. */
  const place = (w: Which, c: Cut) => want[w] ?? c.video.currentTime

  // ── What the other cut goes with ────────────────────────────────────────
  const matchAt = (by: Which, frame: number, near?: Link | null): Match => match(links, by, Math.floor(frame), near)

  /** With no change map there's nothing to go by: they run on from where they are. */
  const refit = () => {
    if (mapped) return
    const [o, n] = [cutOf('old'), cutOf('new')]
    if (!o || !n) return
    const at = Math.floor(recAt(o, place('old', o))) - Math.floor(recAt(n, place('new', n)))
    const far = 1e7
    links = [[-far, far, -far + at, far + at, TOGETHER]]
  }

  // ── Stills ──────────────────────────────────────────────────────────────
  const cover = (w: Which) => {
    if (covered[w]) return
    covered[w] = true
    landed = 0
    if (!grabbed) {
      const v = host.cut(w)?.video
      if (v) host.grab(w, v.currentTime)
    }
    grabbed = false
    host.cover(w)
  }
  /** Coming to the last picture that matches: a still of each of the last few
   *  as it's drawn, so the right one goes up whatever the clock says. The
   *  picture can be a frame ahead of the clock as it plays, and a still taken
   *  by the clock was at times of the first frame that doesn't match. */
  const nearEdge = (F: Cut, w: Which, last: number) => {
    if (edging?.last === last || !canFollowFrames(F.video)) return
    const mine = { last, seen: 0 }
    edging = mine
    // A page that isn't looked after every frame (a slow machine, a cut at 60)
    // hears of the last one too late at times: the one before it, then.
    const soon = () => (beat > 0.7 / (F.fps * Math.max(1, F.video.playbackRate)) ? 1 : 0)
    const drawn = (_n: number, meta: { mediaTime: number; expectedDisplayTime?: number }) => {
      if (edging !== mine || follow.is !== 'with' || phase !== 'run' || closed) return
      // Not on this player's clock (Safari, at times): no use.
      if (Math.abs(meta.mediaTime - F.video.currentTime) > 0.25) return
      const t = meta.mediaTime + 0.5 / F.fps
      const frame = Math.floor(recAt(F, t))
      // Heard of late: by now what's on screen may be the one after it.
      const late = mine.seen > 0 && (now(F) >= frame + 1 || performance.now() - (meta.expectedDisplayTime ?? Infinity) > 100 / F.fps)
      if (frame <= last && !late) {
        // Its own time is asked: between being told of a frame and copying it,
        // the player can have gone on to the next.
        if (host.grab(w, t, clockOf(F, last + 1))) {
          grabbed = true
          mine.seen++
        }
      }
      if (frame >= last - soon()) atEdge(F, w, performance.now())
      else requestFrame(F.video, drawn)
    }
    requestFrame(F.video, drawn)
  }
  const uncover = (w: Which) => {
    landed = 0
    if (!covered[w]) return
    ;(globalThis as any).__tw?.push(`${Math.round(performance.now())} uncover ${follow.is} F ${now(host.cut(w)!).toFixed(1)}`)
    covered[w] = false
    host.uncover(w)
  }

  // ── Moving ──────────────────────────────────────────────────────────────
  const setRate = (v: HTMLVideoElement, r: number) => {
    if (Math.abs(v.playbackRate - r) > 1e-4) v.playbackRate = r
  }
  const go = (v: HTMLVideoElement) => void v.play().catch(() => {})
  const to = (places: Partial<Record<Which, number>>) => {
    want = { ...want, ...places }
    pump()
  }
  /** Both at once, and only when both have landed: the latest place wins. */
  const pump = () => {
    if (want.old === undefined && want.new === undefined) return true
    const cuts = { old: cutOf('old'), new: cutOf('new') }
    if (cuts.old?.video.seeking || cuts.new?.video.seeking) return false
    const next = want
    want = {}
    for (const w of ['old', 'new'] as const) {
      const t = next[w]
      const v = cuts[w]?.video
      if (t === undefined || !v) continue
      // A seek to where the clock is already is no seek, to either engine.
      if (Math.abs(v.currentTime - t) > 1.5e-3) v.currentTime = t
      else if (sure[w]) v.currentTime = t + 2e-3
      sure[w] = false
    }
    return !cuts.old?.video.seeking && !cuts.new?.video.seeking
  }
  const settled = () => want.old === undefined && want.new === undefined && !cutOf('old')?.video.seeking && !cutOf('new')?.video.seeking

  /** The other cut to where it goes with `by` at time `t`, both exact. */
  const together = (by: Which, t: number) => {
    const c = cutOf(by)
    const f = cutOf(other(by))
    if (!c) return
    const m = matchAt(by, recAt(c, t))
    to(f ? { [by]: t, [other(by)]: middle(f, m.frame) } : { [by]: t })
  }

  const halt = () => {
    phase = 'still'
    following.old++
    following.new++
    edging = null
    grabbed = false
    trim = 0
    for (const w of ['old', 'new'] as const) {
      const c = host.cut(w)
      if (!c) continue
      if (!c.video.paused) c.video.pause()
      setRate(c.video, 1)
      solo[w].dir = 0
      solo[w].rate = 1
      solo[w].shuttled = false
    }
  }
  const haltOne = (w: Which) => {
    const c = host.cut(w)
    if (c) {
      if (!c.video.paused) c.video.pause()
      setRate(c.video, 1)
    }
    following[w]++
    solo[w] = { dir: 0, rate: 1, shuttled: false, last: 0 }
  }
  /** The other cut to the very frame that goes with the leader's. */
  const settle = (by: Which) => {
    const c = cutOf(by)
    const f = cutOf(other(by))
    if (!c || !f) return
    const m = matchAt(by, recAt(c, place(by, c)))
    if (Math.floor(recAt(f, place(other(by), f))) !== m.frame) to({ [other(by)]: middle(f, m.frame) })
  }
  /** Stopped as they played: both asked for the frame the leader has on
   *  screen. The clock can be a frame off the picture when a player stops,
   *  either way, so it's the frame last drawn that counts, and neither
   *  player's own word that it's there already. */
  const rest = (by: Which) => {
    const c = cutOf(by)
    if (!c) return
    let frame = Math.floor(now(c))
    const at = drawnAt[by]
    const drawn = at === null ? null : Math.floor(recAt(c, at + 0.5 / c.fps))
    if (drawn !== null && Math.abs(drawn - frame) <= Math.max(1, c.video.playbackRate) + 1) frame = drawn
    sure[by] = sure[other(by)] = true
    if (ganged) together(by, middle(c, frame))
    else to({ [by]: middle(c, frame) })
  }
  /** Follows what a cut draws, while it plays. */
  const follows = (by: Which) => {
    const v = cutOf(by)?.video
    drawnAt[by] = null
    if (!v || !canFollowFrames(v)) return
    const mine = ++following[by]
    const seen = (_n: number, meta: { mediaTime: number }) => {
      if (mine !== following[by] || closed) return
      drawnAt[by] = meta.mediaTime
      requestFrame(v, seen)
    }
    requestFrame(v, seen)
  }

  // ── Together ────────────────────────────────────────────────────────────
  const begin = (rate: number, shuttled: boolean) => {
    refit()
    // Whoever's heard leads, if it's on the same picture anyway; else the one
    // that was moved, so what only it has is seen.
    lead = active
    if (!chosen && host.muted(active) && !host.muted(other(active))) {
      const c = cutOf(active)
      const o = cutOf(other(active))
      const m = c && matchAt(active, recAt(c, place(active, c)))
      if (o && m && m.link && m.link[4] === SAME && m.runs) lead = other(active)
    }
    solo[lead] = { dir: 1, rate, shuttled, last: 0 }
    phase = 'start'
    since = performance.now()
    settle(lead)
    wake()
  }

  /** Both have their picture: off they go. */
  const startBoth = (at: number) => {
    grabbed = false
    edging = null
    const L = cutOf(lead)
    const F = cutOf(other(lead))
    if (!L) return halt()
    const late = at - since > GIVE_UP_MS
    if (!pump() && !late) return
    if (!late && (!ready(L.video) || (F && !ready(F.video)))) return
    if (covered[other(lead)] && ++landed <= DRAWN) return
    const { rate } = solo[lead]
    phase = 'run'
    trim = 0
    slow = { old: 0, new: 0 }
    calm = performance.now() + runsIn()
    turned = false
    tries = 0
    setRate(L.video, rate)
    const m = matchAt(lead, now(L))
    if (F && m.link && m.runs) {
      setRate(F.video, (rate * L.fps) / F.fps)
      follow = { is: 'with', link: m.link }
      if (covered[other(lead)]) uncover(other(lead))
      // Ahead, after a wait: it lets the leader catch up first.
      if (now(F) - (linkStart(m.link, other(lead)) + now(L) - linkStart(m.link, lead)) < 1) go(F.video)
    } else follow = { is: 'hold' }
    go(L.video)
    follows(lead)
  }

  /** Loading, not a passing hiccup. */
  const loading = (w: Which, v: HTMLVideoElement, at: number) => {
    const moved = v.currentTime !== seenAt[w]
    seenAt[w] = v.currentTime
    if (moved || v.paused || v.seeking || v.readyState >= 3 || atEnd(v)) {
      slow[w] = 0
      return false
    }
    if (!slow[w]) slow[w] = at
    return at - slow[w] > LOADING_MS
  }

  /** Off to frame `at` of its cut, in `link`, with its last picture kept up. */
  const jump = (F: Cut, w: Which, link: Link, at: number, t: number) => {
 ;(globalThis as any).__tw?.push(`${Math.round(performance.now())} jump from ${follow.is} cov ${covered[w]} at ${at.toFixed(1)} link ${link[0]} F ${now(F).toFixed(1)} L ${now(cutOf(lead)!).toFixed(1)} pace ${pace[w].seek.toFixed(2)} ${pace[w].start.toFixed(2)}`)
    cover(w)
    edging = null
    F.video.pause()
    follow = { is: 'jump', link, at: Math.min(Math.max(at, linkStart(link, w)), linkEnd(link, w) - 1), step: 'seek', since: t, drawn: false, learnt: false }
    F.video.currentTime = middle(F, Math.floor(follow.at))
  }

  /** The last frame of its cut that goes with the leader in a link. */
  const lastOf = (l: Link, w: Which) =>
    linkStart(l, w) + Math.min(linkEnd(l, w) - linkStart(l, w), linkEnd(l, lead) - linkStart(l, lead)) - 1

  /** The last picture that matches is up: its still stays, and the player goes
   *  on to what comes next, or waits on it. */
  const atEdge = (F: Cut, w: Which, at: number) => {
    const L = cutOf(lead)
    if (!L || follow.is !== 'with') return
    const l = follow.link
    const fL = now(L)
    const { rate } = solo[lead]
    const m = matchAt(lead, fL, l)
    const end = linkEnd(l, lead)
    const next = m.link && m.link !== l && m.runs ? m.link : end - fL < 3 * Math.max(1, rate) ? links.find((x) => linkStart(x, lead) === end) ?? null : null
    tries = 0
    if (next) {
      const from = Math.max(fL, linkStart(next, lead))
      const soon = (pace[w].seek + pace[w].start) * rate * L.fps
      return jump(F, w, next, linkStart(next, w) + from - linkStart(next, lead) + soon, at)
    }
    cover(w)
    hold(F, w, lastOf(l, w), l)
  }

  const run = (at: number, dt: number) => {
    const w = other(lead)
    const L = cutOf(lead)
    const F = cutOf(w)
    if (!L) return halt()
    // Its end, or something else stopped it (another player, the browser).
    if (L.video.paused || L.video.ended) return pause()
    const { rate } = solo[lead]
    if (loading(lead, L.video, at) || (F && follow.is === 'with' && loading(w, F.video, at))) {
      // One is loading: both wait, and go on together.
      L.video.pause()
      F?.video.pause()
      phase = 'start'
      since = at
      if (follow.is === 'jump') settle(lead)
      return
    }
    if (!F) return
    const fL = now(L)
    const base = (rate * L.fps) / F.fps
    const near = follow.is === 'hold' ? null : follow.link
    const m = matchAt(lead, fL, near)
    /** Where the other should be, with how far into the frame. */
    const target = (l: Link, f = fL) => linkStart(l, w) + f - linkStart(l, lead)
    /** Frames the leader plays in this many seconds. */
    const span = (s: number) => s * rate * L.fps
    const learn = pace[w]

    if (follow.is === 'with') {
      const l = follow.link
      const fF = now(F)
      const last = lastOf(l, w)
      const left = Math.min(last + 1 - fF, linkEnd(l, lead) - fL)
      const scale = Math.max(1, rate)
      if (left < 4 * scale && !F.video.paused) nearEdge(F, w, last)
      // By the clock only if the player doesn't say what it draws: a frame
      // early, as the picture can be a frame ahead.
      const told = edging?.last === last && edging.seen > 0
      if (m.link !== l || F.video.ended || left < (told ? -0.5 : 1 + 1.6 * dt * rate * F.fps)) return atEdge(F, w, at)
      if (F.video.paused) return fF - target(l) <= span(learn.start) ? go(F.video) : undefined
      const off = fF - target(l)
      if (Math.abs(off) > LOST * F.fps * Math.max(1, rate)) return jump(F, w, l, target(l) + span(learn.seek + learn.start), at)
      ;(globalThis as any).__tw?.push(`off ${off.toFixed(2)} ${trim.toFixed(2)} dt ${dt.toFixed(3)} beat ${beat.toFixed(3)}`)
      keep(L, F, w, off, rate, base)
      return
    }

    if (follow.is === 'hold') {
      if (!pump()) return
      // Something's coming that goes with the leader: be there, ready, under
      // the still.
      const link = m.link && m.runs && m.link !== follow.spent ? m.link : nextLink(links, lead, Math.floor(fL))
      if (!link) {
        if (covered[w] && !F.video.seeking && ++landed > DRAWN) uncover(w)
        return
      }
      const coming = linkStart(link, lead) - fL
      if (coming <= 0) return jump(F, w, link, target(link) + span(learn.seek + learn.start), at)
      if (coming < span(1.5)) return jump(F, w, link, linkStart(link, w), at)
      if (covered[w] && !F.video.seeking && ++landed > DRAWN) uncover(w)
      return
    }

    // On its way to where the leader will be.
    const j = follow
    const need = target(j.link)
    if (fL >= linkEnd(j.link, lead)) {
      // The leader has been through it already (a shot shorter than the move).
      if (m.link && m.runs) return jump(F, w, m.link, target(m.link) + span(learn.seek + learn.start), at)
      return hold(F, w, m.frame)
    }
    if (j.step === 'seek') {
      if (F.video.seeking) return
      if (at - j.since < 4000) learn.seek += 0.3 * (Math.min(1, (at - j.since) / 1000) - learn.seek)
      j.step = 'ready'
    }
    if (j.step === 'ready') {
      if (!ready(F.video)) {
        // Still loading, and the leader has gone by: further on, then.
        if (need > j.at + span(1)) jump(F, w, j.link, need + span(learn.seek + learn.start + 0.3), at)
        return
      }
      if (need + span(learn.start) < j.at) return
      setRate(F.video, base)
      calm = 0
      turned = false
      j.step = 'run'
      j.since = at
      trim = 0
      go(F.video)
      if (canFollowFrames(F.video)) {
        const first = F.video.currentTime
        const seen = (_n: number, meta: { mediaTime: number }) => {
          if (follow !== j) return
          if (F.video.currentTime > first && meta.mediaTime >= first - 1 / F.fps) j.drawn = true
          else requestFrame(F.video, seen)
        }
        requestFrame(F.video, seen)
      } else j.drawn = true
      return
    }
    const took = at - j.since
    const fF = now(F)
    if (fF >= lastOf(j.link, w) + 0.9) return hold(F, w, lastOf(j.link, w), j.link)
    const off = fF - need
    if (fF <= Math.floor(j.at) + 0.75 || took < runsIn()) return
    if (!j.learnt) {
      // How late or early it got going this time: so much the other way next.
      j.learnt = true
      learn.start = Math.min(0.6, Math.max(0, learn.start - (0.7 * off) / (F.fps * rate)))
    }
    ;(globalThis as any).__tw?.push(`run off ${off.toFixed(2)} took ${took.toFixed(0)} ${j.drawn} ${trim.toFixed(2)}`)
    keep(L, F, w, off, rate, base)
    if (follow !== j) return
    if (fL >= linkStart(j.link, lead) && (j.drawn || took > 500) && (Math.abs(off) < (trims() ? 0.6 : 0.6 + 0.45 * tries) * Math.max(1, rate) || took > 1500)) {
      uncover(w)
      follow = { is: 'with', link: j.link }
    }
  }

  /** Nothing goes with the leader here: its last matching picture stays. */
  const hold = (F: Cut, w: Which, frame: number, spent?: Link) => {
    F.video.pause()
    setRate(F.video, 1)
    trim = 0
    landed = 0
    edging = null
    tries = 0
    follow = { is: 'hold', spent }
    // Even if the clock says it's there: the picture under the still can be
    // the one after.
    sure[w] = true
    want = { ...want, [w]: middle(F, frame) }
  }

  // Safari's engine stands still for some 250 ms at every change of speed, so
  // there it isn't made up that way. Its two clocks don't part once they run:
  // what's off is off from the start, and it's started again, under its still,
  // with what was learnt from this time. Nearer isn't asked for each time.
  const runsIn = () => (trims() ? STEADY_MS : 350)
  const trims = () => host.trims?.() ?? !isWebKitOnly()
  const again = (F: Cut, w: Which, off: number, rate: number, at: number) => {
    const l = follow.is === 'hold' ? null : follow.link
    if (!l || Math.abs(off) < (0.6 + 0.45 * tries) * Math.max(1, rate)) return
    const L = cutOf(lead)
    if (!L) return
    tries++
    const need = linkStart(l, w) + now(L) - linkStart(l, lead)
    if (follow.is === 'with') pace[w].start = Math.min(0.6, Math.max(0, pace[w].start))
    jump(F, w, l, need + (pace[w].seek + pace[w].start) * rate * L.fps, at)
  }

  /** `off`: frames the follower is ahead. The silent one makes it up. A
   *  player loses a moment each time its speed changes (Chrome, some 40 ms), so
   *  it goes past by what the change back will cost: put right to nothing, it
   *  was off again as soon as it was right. What it costs is learnt. */
  const keep = (L: Cut, F: Cut, w: Which, off: number, rate: number, base: number) => {
    const at = performance.now()
    if (at < calm) return
    if (!trims()) return again(F, w, off, rate, at)
    const scale = Math.max(1, rate)
    const quiet = host.muted(w) ? w : host.muted(lead) ? lead : null
    const mine = quiet === lead ? lead : w
    // Which way the one trimmed moves `off` as it falls back.
    const falls = mine === lead ? -1 : 1
    if (turned) {
      turned = false
      turn[mine] = Math.min(0.1, Math.max(0, turn[mine] - (0.7 * falls * off) / (F.fps * scale)))
    }
    // Nor is less than a change of speed itself would put it off by.
    const allowed = Math.max(OFF, SLACK * F.fps, Math.min(0.6, 0.6 * turn[mine] * F.fps)) * scale
    if (trim === 0 && Math.abs(off) < allowed) return
    const over = off - falls * turn[mine] * F.fps * scale
    if (trim !== 0 && (Math.abs(over) < RIGHT * scale || Math.sign(over) !== Math.sign(trim))) {
      trim = 0
      setRate(F.video, base)
      setRate(L.video, rate)
      calm = at + STEADY_MS
      turned = true
      return
    }
    const most = !quiet ? HEARD : covered[w] && quiet === w ? HIDDEN : Math.abs(off) > scale ? HARD : SOFT
    const by = Math.min(most, Math.max(0.01, Math.abs(over) / (F.fps * 0.3 * scale)))
    // Set once and left, unless it turns out to need a good deal more.
    if (Math.abs(trim) > by / 1.5) return
    trim = Math.sign(over) * by
    if (mine === lead) setRate(L.video, rate * (1 + trim))
    else setRate(F.video, base * (1 - trim))
  }

  // ── J: a video can't play backwards, so it goes back by the clock ─────────
  const back = (s: Solo, w: Which, at: number) => {
    const c = cutOf(w)
    if (!c) return haltOne(w)
    if (ganged ? !settled() : c.video.seeking) return
    const dt = Math.min(LONGEST, Math.max(0, (at - s.last) / 1000))
    s.last = at
    if (dt <= 0) return
    const t = Math.max(0, c.video.currentTime - dt * s.rate)
    if (c.video.currentTime <= 0) return ganged ? halt() : haltOne(w)
    if (ganged) together(w, t)
    else c.video.currentTime = t
  }

  // ── Each refresh ────────────────────────────────────────────────────────
  const tick = (at: number) => {
    raf = 0
    if (closed) return
    const dt = Math.min(0.1, before ? (at - before) / 1000 : 1 / 60)
    before = at
    beat = Math.max(dt, beat * 0.9)
    if (ganged) {
      if (phase === 'start') startBoth(at)
      else if (phase === 'run') run(at, dt)
      else if (solo[lead].dir === -1) back(solo[lead], lead, at)
      else {
        const there = pump()
        for (const w of ['old', 'new'] as const) if (there && covered[w] && ++landed > DRAWN) uncover(w)
      }
    } else {
      const there = pump()
      for (const w of ['old', 'new'] as const) {
        const v = host.cut(w)?.video
        if (there && covered[w] && ++landed > DRAWN) uncover(w)
        if (solo[w].dir === -1) back(solo[w], w, at)
        else if (solo[w].dir === 1 && v && v.paused && v.readyState > 0 && at - solo[w].last > 300) haltOne(w)
      }
    }
    tell()
    if (busy()) wake()
    else before = 0
  }
  const busy = () =>
    phase !== 'still' || solo.old.dir !== 0 || solo.new.dir !== 0 || !settled() || covered.old || covered.new
  const wake = () => {
    if (!raf && !closed) raf = requestAnimationFrame(tick)
  }

  // ── What's told ─────────────────────────────────────────────────────────
  const isPlaying = () => (ganged ? phase !== 'still' || solo[lead].dir !== 0 : solo[active].dir !== 0)
  const shows = (): Record<Which, Match['what']> => {
    const out: Record<Which, Match['what']> = { old: 'same', new: 'same' }
    if (!ganged || !mapped) return out
    const by = isPlaying() ? lead : active
    const c = cutOf(by)
    const f = cutOf(other(by))
    if (!c || !f || c.video.readyState < 1 || f.video.readyState < 1) return out
    const m = matchAt(by, recAt(c, place(by, c)), phase === 'run' && follow.is !== 'hold' ? follow.link : null)
    out[other(by)] = m.what
    // Both stopped, each put where it is by hand (the tails of a shot trimmed
    // in one): the same shot, but not the same picture.
    if (!isPlaying() && settled() && m.what === 'same' && Math.floor(now(f)) !== m.frame) out[other(by)] = 'none'
    return out
  }
  const tell = () => {
    const s: TwinState = { playing: isPlaying(), active, shows: shows() }
    const key = JSON.stringify(s)
    if (key === told) return
    told = key
    host.changed(s)
  }

  // ── The controls ────────────────────────────────────────────────────────
  const pause = () => {
    if (!ganged) {
      const ran = solo[active].dir === 1
      haltOne(active)
      if (ran) rest(active)
    } else {
      const ran = phase === 'run'
      const was = phase !== 'still' || solo[lead].dir !== 0
      halt()
      if (ran) rest(lead)
      else if (was) settle(lead)
    }
    wake()
    tell()
  }
  const play = (rate = 1, shuttled = false) => {
    if (ganged) {
      if (phase === 'run') {
        // Faster, as it goes.
        solo[lead] = { ...solo[lead], rate, shuttled }
        const [L, F] = [cutOf(lead), cutOf(other(lead))]
        trim = 0
        if (L) setRate(L.video, rate)
        if (L && F) setRate(F.video, (rate * L.fps) / F.fps)
      } else {
        solo[lead].dir = 0
        begin(rate, shuttled)
      }
    } else {
      const c = cutOf(active)
      if (!c) return
      solo[active] = { dir: 1, rate, shuttled, last: performance.now() }
      setRate(c.video, rate)
      go(c.video)
      follows(active)
    }
    wake()
    tell()
  }
  /** Which side a pair of places is led by. */
  const heard = (): Which => (!host.muted('new') ? 'new' : !host.muted('old') ? 'old' : 'new')

  return {
    play: () => play(),
    pause,
    toggle: () => (isPlaying() ? pause() : play()),
    /** L and J: forward and back, faster with each press. */
    forward: () => {
      const s = solo[ganged ? lead : active]
      play(s.dir === 1 && s.shuttled ? faster(s.rate) : 1, true)
    },
    back: () => {
      const w = ganged ? (phase === 'still' && solo[lead].dir === 0 ? active : lead) : active
      const s = solo[w]
      const rate = s.dir === -1 ? faster(s.rate) : 1
      if (ganged) {
        refit()
        halt()
        settle(w)
        lead = w
      } else haltOne(w)
      solo[w] = { dir: -1, rate, shuttled: true, last: performance.now() }
      wake()
      tell()
    },
    step: (frames: number) => {
      const w = active
      if (isPlaying()) pause()
      const c = cutOf(w)
      if (!c) return
      refit()
      const fps = c.pictureFps || c.fps
      const f = Math.max(0, Math.floor(place(w, c) * fps + 1e-6) + frames)
      const t = clamp(c, (f + 0.5) / fps)
      if (ganged) together(w, t)
      else to({ [w]: t })
      wake()
      tell()
    },
    /** A cut's own bar, or its lane of the map: held, moved, let go. */
    scrub: (w: Which, t: number) => {
      if (resume === null) {
        resume = ganged ? isPlaying() : solo[w].dir !== 0
        refit()
        if (ganged) halt()
        else haltOne(w)
      }
      active = w
      chosen = false
      const c = cutOf(w)
      if (!c) return
      // With no change map, a cut's own bar moves that cut alone.
      if (ganged && mapped) together(w, clamp(c, t))
      else to({ [w]: clamp(c, t) })
      wake()
      tell()
    },
    scrubEnd: () => {
      const on = resume
      resume = null
      if (on) play()
    },
    /** Each side to a place of its own, stopped: marks, I and O, a change
     *  picked. Ganged with `by`, only that side's place counts and the other
     *  goes with it. */
    put: (places: Partial<Record<Which, number>>, by: Which | null = null, alone = false) => {
      if (ganged) halt()
      else for (const w of ['old', 'new'] as const) if (places[w] !== undefined) haltOne(w)
      resume = null
      if (by) active = by
      chosen = alone
      const c = by && ganged && mapped ? cutOf(by) : null
      if (by && c && places[by] !== undefined) together(by, clamp(c, places[by]!))
      else to(places)
      wake()
      tell()
    },
    /** From the start of a loop again, as it was playing. */
    again: (w: Which, t: number) => {
      const c = cutOf(w)
      if (!c) return
      if (!ganged) {
        c.video.currentTime = clamp(c, t)
        return
      }
      const { rate, shuttled } = solo[lead]
      halt()
      active = w
      together(w, clamp(c, t))
      begin(rate, shuttled)
      tell()
    },
    /** Who leads now: whose loop counts. */
    leading: () => (ganged && phase !== 'still' ? lead : active),
    select: (w: Which) => {
      active = w
      chosen = false
      tell()
    },
    heard,
    /** Stopped, and off both players: something else plays them (Old, then new). */
    release: () => {
      halt()
      want = {}
      uncover('old')
      uncover('new')
      tell()
    },
    setGang: (on: boolean) => {
      if (on === ganged) return
      if (on) {
        // The other cut comes to the selected one, which goes on as it is.
        const { dir, rate, shuttled } = solo[active]
        const w = other(active)
        const L = cutOf(active)
        const F = cutOf(w)
        haltOne(w)
        ganged = true
        lead = active
        chosen = false
        refit()
        if (dir === 1 && L && F) {
          phase = 'run'
          trim = 0
          slow = { old: 0, new: 0 }
          solo[lead] = { dir, rate, shuttled, last: 0 }
          follow = { is: 'hold' }
          follows(lead)
          const m = matchAt(lead, now(L))
          if (!m.link || !m.runs) want = { ...want, [w]: middle(F, m.frame) }
          cover(w)
        } else if (dir !== -1) settle(active)
      } else {
        const going = phase !== 'still'
        const { dir, rate, shuttled } = solo[lead]
        const w = other(lead)
        const F = cutOf(w)
        const on = going && follow.is === 'with'
        const at = performance.now()
        ganged = false
        phase = 'still'
        trim = 0
        // Playing, both go on, each by itself.
        for (const s of ['old', 'new'] as const) {
          const v = cutOf(s)?.video
          if (v) setRate(v, dir === 1 ? rate : 1)
        }
        if (going) solo[lead] = { dir: 1, rate, shuttled, last: at }
        if (on) solo[w] = { dir: 1, rate, shuttled: false, last: at }
        else {
          F?.video.pause()
          if (going && F && covered[w]) {
            const L = cutOf(lead)
            if (L) want = { ...want, [w]: middle(F, matchAt(lead, now(L)).frame) }
          }
        }
        if (going) {
          const L = cutOf(lead)
          if (L?.video.paused) go(L.video)
        }
      }
      wake()
      tell()
    },
    setLinks: (l: Link[], map: boolean) => {
      mapped = map
      if (map) links = l
      tell()
    },
    /** The players moved or loaded by themselves (opening): what's shown. */
    look: () => {
      if (!closed) tell()
    },
    state: (): TwinState => ({ playing: isPlaying(), active, shows: shows() }),
    /** React mounts an effect twice in development: closed, and open again. */
    open: () => {
      closed = false
      wake()
    },
    close: () => {
      closed = true
      cancelAnimationFrame(raf)
      raf = 0
    },
  }
}

export type Transport = ReturnType<typeof makeTransport>
