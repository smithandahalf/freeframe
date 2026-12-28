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
import { makeRelay } from '@/lib/twin-relay'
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
  /** Looping: where this cut's stretch starts, s; null when it isn't. */
  loop?: (w: Which) => number | null
  /** Keep a copy of what this player shows, its still or its picture; and later
   *  put that copy up over it. Apart from `grab`'s, which come and go. */
  keep?: (w: Which) => void
  /** ...and where it ends, s. */
  loopEnd?: (w: Which) => number | null
  putKept?: (w: Which) => void
  changed: (s: TwinState) => void
  /** Small errors are made up by speed (see `keep`); false: only by moving
   *  again, under a still. */
  trims?: () => boolean | undefined
  /** What it does and why, for the preview's lab and for tests. */
  told?: (what: string) => void
  /** Every player of this cut, its own first, where it has more (lib/
   *  twin-relay); and the one to have on screen. */
  decks?: (w: Which) => HTMLVideoElement[]
  front?: (w: Which, i: number) => void
  /** For the lab: a part of it left out, to see what it costs. */
  without?: (part: 'passing' | 'rolling' | 'truth') => boolean | undefined
}

export interface TwinState {
  /** What Play and Space would pause: both, or the selected one. */
  playing: boolean
  active: Which
  /** What each shows against the other; 'same' when there's nothing to say. */
  shows: Record<Which, Shows>
}
/** `loading`: both wait for this one, or it's on its way to join. `failed`: it
 *  was asked for again and again and didn't come; both have stopped, and Play
 *  tries afresh. `behind`: the same, as it never got in step. */
export type Shows = Match['what'] | 'loading' | 'failed' | 'behind'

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
/** Waiting this long, ms, it's said on the picture. */
const SAID_MS = 400
/** Waiting this long, ms, the picture is asked for again... */
const RETRY_MS = 8000
/** ...so many times; then both stop, and it's said. One never starts without
 *  the other. */
const RETRIES = 3
/** Moving to where it goes with the leader for this long, ms, with no picture:
 *  the leader waits for it. */
const JOIN_MS = 1000
/** Past an edit with players taking turns, ms: the leader has gone on beside the
 *  last matching picture this long. Then both wait, are put on the same picture
 *  and go on together: the right pair comes before running on. Sooner where none
 *  is even going yet; longer each time it doesn't help, up to so many times. */
const APART_MS = 350
const NONE_MS = 40
const WAITS = 3
/** After such a wait they aren't just started, as neither can be started to the
 *  frame: both are run up to the picture they wait on from this much before it,
 *  s, silent and under its stills, and are seen from there if the other is in
 *  step. If it isn't: again, from twice as far; then with the other cut's own
 *  player alone, put right by what it was out by. If that can't be done either
 *  both stay on the pair, and it's said: never on, side by side, but apart. */
const RUN_UP_S = 1.2
/** Safari's engine starts a player on the beat of the sound output, one buffer of
 *  4096 samples: measured on the Mac Studio, two players' clocks were always
 *  whole beats apart (85.3 ms at 48 kHz), start after start, and never drifted.
 *  So where the second is put decides whether it can be right at all. */
const BEATS = [4096 / 48000, 4096 / 44100]
/** ...and for the first 0.3 s or so after play() its clock reads one beat further
 *  on than it is, quite steadily, and then falls back (the Studio: 11.5 frames
 *  apart, then 9.5 for good, start after start). It's believed once it has
 *  fallen back, or after this long, ms. */
const TRUE_MS = 450
/** Refreshes after a stop before it's settled which frame was drawn last: one
 *  already on its way to the screen still comes. */
const REST = 3
/** How often a still is taken in passing while the two run, ms. */
const PASSING_MS = 120
/** The most one step of J makes up for, s (as lib/shuttle). */
const LONGEST = 0.5
/** Refreshes after a paused seek has landed before the still comes off: the
 *  engine says it's there a little before it has drawn it. */
const DRAWN = 3
/** Going round a loop, a further player is waited for so long, ms. */
const CUE_MS = 600
/** The players behind the picture go to a loop's start this long before its
 *  end, s: then only the leader is left to move as it goes round. */
const ROUND_S = 1.5
/** Into a frame by this, s: right on its edge, the time an engine gives back
 *  can read as the frame before. */
const INSIDE = 0.003
/** A page held up for longer than this, s, isn't allowed for in full. */
const HELD_UP = 0.2

/** How long a player takes from play() to moving, and to seek, s; learned. */
interface Pace {
  start: number
  seek: number
}

type Follow =
  | { is: 'with'; link: Link }
  /** `spent`: the link it has shown all of, the leader maybe not quite yet. */
  | { is: 'hold'; spent?: Link; skip?: boolean }
  /** Moving to `at` (a frame of its own cut) in `link`, under its still. */
  | { is: 'jump'; link: Link; at: number; step: 'seek' | 'ready' | 'run'; since: number; drawn: boolean; learnt: boolean; was: number; still: number; first?: boolean; from: number; top: number }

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
  const first = (): Pace => ({ start: (host.trims?.() ?? !isWebKitOnly()) ? 0.06 : 0.25, seek: 0.1 })
  const pace: Record<Which, Pace> = { old: first(), new: first() }
  /** Ganged: `start` waits for both, then `run`. */
  let phase: 'still' | 'start' | 'run' = 'still'
  let since = 0
  /** Times the pictures waited for were asked for again. */
  let asked = 0
  /** Which never came. */
  const failed: Record<Which, boolean> = { old: false, new: false }
  let behindHand = false
  /** When it left for where it goes with the leader; 0 when it's there. */
  let left = 0
  /** Times the leader had gone by before it had its picture. */
  let missed = 0
  /** Times both have waited for the other's picture since it was last up; and
   *  when they last set off, ms. */
  let waits = 0
  let ranAt = 0
  /** Taken over as it played, and the other cut hasn't joined it yet: it plays
   *  on, whatever the other has to do. */
  let adopted = false
  /** Stopped, and the last frame may not have been drawn yet. */
  let resting: { by: Which; n: number } | null = null
  let follow: Follow = { is: 'hold' }
  let trim = 0
  /** Just put back to its own speed: left alone until then, and then looked at. */
  let calm = 0
  let turned = false
  /** Started again in this stretch, so many times. */
  let tries = 0
  /** Safari's engine: its beat, s, and a time of the leader's on it: of this
   *  leader, since it last started, on its own clock. It says where in the beat,
   *  never how far along: nothing may wait for it to be reached. Not known yet
   *  (`offBeat`), the first go measures it and the next is right. */
  let beat0 = BEATS[0]
  let onBeat = 0
  /** Beats the second to start comes after the first. */
  let behind = 1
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
  /** Going round a loop: each has a still up, until both have their picture
   *  from the start of it. */
  let round = false
  /** ...and playing already under it, for so many refreshes: -1, no more. */
  let opening = -1
  /** The pair to have up while a loop goes round, known to go together: the
   *  loop's first, once both have stood on it; until then the last that was
   *  right. Never just what's up as it goes round: a machine held up can have
   *  one cut some frames ahead just then, and it would stand there, seen. */
  let loopPair: { by: Which; from: number; first: boolean; links: Link[]; on: (HTMLVideoElement | string)[] } | null = null
  /** A still has been taken and not put up yet. */
  let grabbed = false
  /** Refreshes with nothing going on. */
  let quiet = 0
  /** When a still was last taken in passing, ms. */
  let passing = 0
  /** Watching for the last picture of a stretch to be drawn. */
  let edging: { last: number; seen: number } | null = null
  /** While something is dragged: what each cut dragged goes back to, null if
   *  it was stopped. Ganged there's one, under the leader. */
  let resume: Partial<Record<Which, { rate: number; shuttled: boolean } | null>> | null = null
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
  /** There's a player for it, and it has its picture. */
  const has = (w: Which) => {
    const c = cutOf(w)
    return !!c && ready(c.video)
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

  // ── Players taking turns ────────────────────────────────────────────────
  const relay = makeRelay({
    decks: () => host.decks?.(other(lead)) ?? [],
    leader: () => {
      const c = cutOf(lead)
      return c && { video: c.video, fps: c.fps }
    },
    fps: () => host.cut(other(lead))?.fps ?? 24,
    leadAt: (t) => {
      const c = host.cut(lead)
      return c ? recAt(c, t) : 0
    },
    leadTime: (f) => {
      const c = host.cut(lead)
      return c ? clockOf(c, f) : 0
    },
    at: (t) => {
      const c = host.cut(other(lead))
      return c ? recAt(c, t) : 0
    },
    time: (f) => {
      const c = host.cut(other(lead))
      return c ? clockOf(c, f) : 0
    },
    links: () => links,
    lead: () => lead,
    rate: () => solo[lead].rate,
    beat: () => (trims() ? 0 : beat0),
    // (Marked by its component, once it's being given its film without sound.)
    free: (i) => host.decks?.(other(lead))[i]?.dataset?.silent === '1',
    front: (i) => host.front?.(other(lead), i),
    // (While they run up to a pair its stills stay as they are.)
    grab: (t) => void (roll || host.grab(other(lead), t)),
    still: (up) => void (roll || (up ? host.cover(other(lead)) : host.uncover(other(lead)))),
    told: (x) => host.told?.(x),
  })
  /** Both wait on the pair at the leader's frame `f`, and are run up to it. */
  let roll: { f: number; back: number; most: number; step: 'stop' | 'back' | 'run'; own: boolean; shift: number; offs: number[]; at: number } | null = null
  const hushed = new Map<HTMLVideoElement, number>()
  const hush = (on: boolean) => {
    if (!on) {
      for (const [v, volume] of hushed) v.volume = volume
      hushed.clear()
      return
    }
    for (const v of [cutOf(lead)?.video, ...(host.decks?.(other(lead)) ?? [])]) {
      if (!v || hushed.has(v)) continue
      hushed.set(v, v.volume)
      v.volume = 0
    }
  }
  /** Taking turns was more than this machine can do: not again, on this page. */
  let plain = false
  const turns = () => ganged && mapped && !plain && !!host.decks && relay.can()
  /** The turns end: the cut's own player comes under what's on screen, to
   *  where it goes, and then it's the one shown. */
  let kept = false
  const endTurns = () => {
    if (!relay.on()) return
    const w = other(lead)
    const up = relay.covered()
    const seen = relay.up()
    kept = seen >= 0
    relay.stop()
    if (!up) return
    covered[w] = true
    landed = 0
    const L = cutOf(lead)
    const F = cutOf(w)
    if (L && F) {
      sure[w] = true
      // (The picture up can be a little further on than the leader's clock, as
      // the leader's own is: it stays, rather than go back.)
      const f = matchAt(lead, now(L)).frame
      want = { ...want, [w]: middle(F, seen > f && seen < f + 4 && matchAt(lead, now(L) + seen - f).frame === seen ? seen : f) }
    }
  }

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
    passing = 0
    covered[w] = true
    landed = 0
    const F = cutOf(w)
    // Gone past its last matching picture before anyone looked (the page was
    // held up): what's on screen goes with nothing, so the last still stands.
    const past = !!F && follow.is === 'with' && phase === 'run' && now(F) >= lastOf(follow.link, w) + 1
    if (!grabbed && !past) {
      const v = host.cut(w)?.video
      if (v) host.grab(w, v.currentTime)
    }
    grabbed = false
    host.cover(w)
  }
  /** The player runs on by itself while the page is held up, and shows what
   *  comes after. So where the page has been held up lately, the still goes up
   *  that many frames sooner: a slightly longer hold, not a wrong picture. */
  const early = (F: Cut) => {
    const f = F.fps * Math.max(1, F.video.playbackRate)
    return Math.min(Math.ceil(HELD_UP * f), Math.max(0, Math.ceil(beat * f - 0.7)))
  }
  /** Coming to the last picture that matches: a still of each of the last few
   *  as it's drawn, so the right one goes up whatever the clock says. The
   *  picture can be a frame ahead of the clock as it plays, and a still taken
   *  by the clock was at times of the first frame that doesn't match. */
  const nearEdge = (F: Cut, w: Which, last: number) => {
    if (edging?.last === last || !canFollowFrames(F.video) || !trims()) return
    const mine = { last, seen: 0 }
    edging = mine
    const drawn = (_n: number, meta: { mediaTime: number }) => {
      if (edging !== mine || follow.is !== 'with' || phase !== 'run' || closed) return
      // Not on this player's clock (Safari, at times): no use.
      if (Math.abs(meta.mediaTime - F.video.currentTime) > 0.25) return
      const t = meta.mediaTime + 0.5 / F.fps
      const frame = Math.floor(recAt(F, t))
      // Heard of late: by now what's on screen may be the one after it.
      const late = mine.seen > 0 && now(F) >= last + 1
      if (frame <= last && !late) {
        // Its own time is asked: between being told of a frame and copying it,
        // the player can have gone on to the next.
        if (host.grab(w, t, clockOf(F, last + 1))) {
          grabbed = true
          mine.seen++
        }
      }
      if (frame >= last - early(F)) atEdge(F, w, performance.now())
      else requestFrame(F.video, drawn)
    }
    requestFrame(F.video, drawn)
  }
  const uncover = (w: Which) => {
    landed = 0
    if (!covered[w]) return
    covered[w] = false
    host.uncover(w)
    if (host.decks && w === other(lead)) relay.own()
  }

  // ── A loop's own pair ───────────────────────────────────────────────────
  /** What the kept pair is of: another cut, map or stretch, and it's no use. */
  const showing = () => (['old', 'new'] as const).flatMap((w) => {
    const v = host.cut(w)?.video
    return v ? [v, v.currentSrc] : []
  })
  const keptFor = (by: Which, from: number) =>
    loopPair && loopPair.by === by && Math.abs(loopPair.from - from) < 1e-3 && loopPair.links === links && showing().every((x, i) => x === loopPair!.on[i]) ? loopPair : null
  const keepPair = (by: Which, from: number, first: boolean) => {
    if (!host.keep) return
    host.keep('old')
    host.keep('new')
    loopPair = { by, from, first, links, on: showing() }
  }
  /** What's up now goes together, by the clocks and by what was drawn. */
  const pairRight = (L: Cut, F: Cut) => {
    const w = other(lead)
    const m = matchAt(lead, now(L), follow.is === 'hold' ? null : follow.link)
    // Nothing goes with the leader: its last match, under a still or standing.
    if (!m.runs) return covered[w] || (F.video.paused && !F.video.seeking && Math.floor(now(F)) === m.frame)
    if (follow.is !== 'with' || covered[w] || Math.floor(now(F)) !== m.frame) return false
    // (Safari's engine tells of a frame too late to go by.)
    if (!trims() || !canFollowFrames(L.video) || !canFollowFrames(F.video)) return true
    const [dL, dF] = [drawnAt[lead], drawnAt[w]]
    return dL !== null && dF !== null && matchAt(lead, recAt(L, dL + 0.5 / L.fps), follow.link).frame === Math.floor(recAt(F, dF + 0.5 / F.fps))
  }
  /** Going again, and drawn: both come up at once. */
  const unveil = () => {
    opening = -1
    uncover(lead)
    if (relay.on()) {
      const w = other(lead)
      covered[w] = false
      // (Unless its turns have put something up already.)
      if (!relay.covered()) host.uncover(w)
      return
    }
    // (In Safari's engine it's still on its way to a beat, under its still.)
    if (follow.is !== 'jump') uncover(other(lead))
  }
  const loopStart = (c: Cut, t: number) => clamp(c, clockOf(c, Math.floor(recAt(c, t) + 0.01)) + INSIDE)
  /** Where those behind the picture have been put, on the leader's clock. */
  let preset: number | null = null
  /** The loop is about to go round: what's idle goes to its start already. */
  const setOff = (L: Cut, F: Cut) => {
    const [from, to] = [host.loop?.(lead) ?? null, host.loopEnd?.(lead) ?? null]
    if (from === null || to === null) return
    const left = (to - L.video.currentTime) / solo[lead].rate
    if (left > ROUND_S || left < 0.35) return
    const start = loopStart(L, from)
    if (preset === start || !relay.preset(start, performance.now())) return
    preset = start
    const m = matchAt(lead, recAt(L, start))
    const t = middle(F, m.frame)
    if (Math.abs(F.video.currentTime - t) > 1.5e-3) F.video.currentTime = t
  }
  /** Until both have stood on the loop's first pair, the last right one. */
  const keepLast = (L: Cut, F: Cut | null) => {
    const from = host.keep ? (host.loop?.(lead) ?? null) : null
    if (from === null || keptFor(lead, from)?.first) return
    if (relay.on()) {
      if (relay.paired()) keepPair(lead, from, false)
      return
    }
    if (!F) return
    if (drawnAt[other(lead)] === null && trims()) follows(other(lead))
    if (pairRight(L, F)) keepPair(lead, from, false)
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
  const settled = () => !resting && want.old === undefined && want.new === undefined && !cutOf('old')?.video.seeking && !cutOf('new')?.video.seeking

  /** The other cut to where it goes with `by` at time `t`, both exact. */
  const together = (by: Which, t: number) => {
    const c = cutOf(by)
    const f = cutOf(other(by))
    if (!c) return
    const m = matchAt(by, recAt(c, t))
    to(f ? { [by]: t, [other(by)]: middle(f, m.frame) } : { [by]: t })
  }

  const halt = () => {
    endTurns()
    roll = null
    hush(false)
    phase = 'still'
    preset = null
    round = false
    opening = -1
    adopted = false
    left = 0
    resting = null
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
    // (Just started, Safari's clock can be a beat ahead of the picture.)
    const off = Math.max(1, c.video.playbackRate) * (trims() ? 1 : Math.max(1, beat0 * c.fps)) + 1
    if (drawn !== null && Math.abs(drawn - frame) <= off) frame = drawn
    sure[by] = sure[other(by)] = true
    if (ganged) together(by, middle(c, frame))
    else to({ [by]: middle(c, frame) })
  }
  /** Stopping: what was drawn last is known a moment later. */
  const restSoon = (by: Which) => {
    resting = { by, n: 0 }
    follows(by, true)
  }
  const restNow = () => {
    if (!resting) return
    const { by } = resting
    resting = null
    following[by]++
    rest(by)
  }
  /** Follows what a cut draws, while it plays. */
  const follows = (by: Which, on = false) => {
    const v = cutOf(by)?.video
    if (!on) drawnAt[by] = null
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
    adopted = false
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
    waitForBoth(performance.now())
    settle(lead)
    wake()
  }
  const waitForBoth = (at: number) => {
    phase = 'start'
    since = at
    asked = 0
    left = 0
    landed = 0
    opening = -1
    failed.old = failed.new = false
  }

  /** Both have their picture: off they go. */
  const startBoth = (at: number) => {
    grabbed = false
    edging = null
    const L = cutOf(lead)
    const F = cutOf(other(lead))
    const landedBoth = pump()
    // Round a loop: one of its further players is put ready to start with the
    // leader, as after any stop, while the two land.
    const cueing = round && turns() && want.old === undefined && want.new === undefined
    if (cueing && !relay.cued()) relay.cue(at)
    if (!L || !F || !landedBoth || !ready(L.video) || !ready(F.video)) {
      if (at - since < RETRY_MS * (asked + 1)) return
      if (asked < RETRIES) {
        // Asked for again, where it is: that has the loader look afresh.
        asked++
        for (const w of ['old', 'new'] as const) {
          const c = cutOf(w)
          if (c && !ready(c.video)) c.video.currentTime = clamp(c, (want[w] ?? c.video.currentTime) + 2e-3)
        }
        return
      }
      const missing = { old: !has('old'), new: !has('new') }
      halt()
      Object.assign(failed, missing)
      behindHand = false
      return
    }
    if (roll?.step === 'stop') {
      // Both on the pair they wait on, and drawn: its stills are of these.
      if (++landed <= DRAWN) return
      const [l, w] = [lead, other(lead)]
      uncover(w)
      cover(w)
      cover(l)
      return runUp(L)
    }
    if (roll) {
      // Its further players have gone meanwhile.
      if (!roll.own && !turns()) {
        roll.own = true
        return runUp(L)
      }
      if (!roll.own) {
        if (!relay.cued()) relay.cue(at, roll.f)
        if (!relay.set() && at - since < RETRY_MS) return
      }
      phase = 'run'
      ranAt = at
      roll.step = 'run'
      roll.at = at
      setRate(L.video, solo[lead].rate)
      follow = { is: 'hold' }
      go(L.video)
      follows(lead)
      if (!roll.own) return relay.begin(at, pace[other(lead)].start, true)
      setRate(F.video, (solo[lead].rate * L.fps) / F.fps)
      go(F.video)
      follows(other(lead))
      return
    }
    if (cueing && !relay.set() && at - since < CUE_MS) return
    // Played before the one that starts with the leader is there: once it is.
    if (!round && turns()) {
      if (!relay.cued()) relay.cue(at)
      if (!relay.set() && at - since < RETRY_MS) return
    }
    const from = host.keep ? (host.loop?.(lead) ?? null) : null
    const atFirst = from !== null && Math.abs(L.video.currentTime - from) < 0.9 / L.fps && Math.floor(now(F)) === matchAt(lead, now(L)).frame
    // The loop's first pair is up, and so are both players, under it: they can
    // go. They take longer to get going than their picture takes to be drawn.
    const veiled = round && atFirst && covered.old && covered.new && from !== null && !!keptFor(lead, from)?.first
    if (!veiled && (covered.old || covered.new || (atFirst && !keptFor(lead, from)?.first)) && ++landed <= DRAWN) return
    // Both at once, and before anything takes a still of what's there now.
    if (veiled) opening = 0
    else {
      if (covered[lead]) uncover(lead)
      if (round) uncover(other(lead))
    }
    round = false
    if (!veiled && from !== null && atFirst && !covered[other(lead)]) keepPair(lead, from, true)
    const { rate } = solo[lead]
    phase = 'run'
    ranAt = at
    trim = 0
    slow = { old: 0, new: 0 }
    calm = performance.now() + runsIn()
    turned = false
    tries = 0
    setRate(L.video, rate)
    if (turns()) {
      follow = { is: 'hold' }
      const w = other(lead)
      // After a wait for film the still stays until one is going: the picture
      // on it may be a frame further on than this one's.
      const under = covered[w] && kept && opening < 0
      if (opening >= 0) relay.own()
      else if (under) covered[w] = false
      else if (covered[w]) uncover(w)
      go(L.video)
      follows(lead)
      relay.begin(at, pace[w].start, under)
      return
    }
    const m = matchAt(lead, now(L))
    if (m.link && m.runs) {
      setRate(F.video, (rate * L.fps) / F.fps)
      const w = other(lead)
      if (!trims()) {
        // Started together, the second comes a beat behind the first, always. So
        // it's put that much further on, under a still of the picture it has up
        // (nothing is seen of it), and is right once it moves.
        onBeat = L.video.currentTime
        go(L.video)
        follows(lead)
        jump(F, w, m.link, linkStart(m.link, w) + now(L) + behind * beat0 * rate * L.fps - linkStart(m.link, lead), at)
        ;(follow as { first?: boolean }).first = true
        return
      }
      follow = { is: 'with', link: m.link }
      if (covered[w] && opening < 0) uncover(w)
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
    // (On its way somewhere counts too: nothing here sends it anywhere while it's
    // asked about, so that's the loader, nudging a player that has run dry.)
    if (moved || v.paused || (v.readyState >= 3 && !v.seeking) || atEnd(v)) {
      slow[w] = 0
      return false
    }
    if (!slow[w]) slow[w] = at
    return at - slow[w] > LOADING_MS
  }

  /** Off to frame `at` of its cut, in `link`, with its last picture kept up. */
  const jump = (F: Cut, w: Which, link: Link, at: number, t: number) => {
    cover(w)
    if (!trims() && at > lastOf(link, w)) {
      // The leader will be through it before this could be going: the still
      // stays, and it's made ready for what's next instead.
      host.told?.(`too short to join, ${at.toFixed(2)} past ${lastOf(link, w)}`)
      F.video.pause()
      edging = null
      tries = 0
      left = 0
      follow = { is: 'hold', spent: link, skip: true }
      return
    }
    edging = null
    F.video.pause()
    if (!left) left = t
    const near = Math.min(Math.max(at, linkStart(link, w)), linkEnd(link, w) - 1)
    // Where it really goes is what its start is timed by.
    const to = trims() ? Math.floor(near) + 0.5 : near
    host.told?.(`to ${to.toFixed(2)} from ${follow.is}, leader ${now(cutOf(lead) ?? F).toFixed(2)}, tries ${tries}, seek ${pace[w].seek.toFixed(3)} start ${pace[w].start.toFixed(3)}`)
    follow = { is: 'jump', link, at: to, step: 'seek', since: t, drawn: false, learnt: false, was: NaN, still: 0, top: -Infinity, from: now(cutOf(lead) ?? F) }
    // To the beat, where that's how it starts: not to the middle of a frame.
    F.video.currentTime = trims() ? middle(F, Math.floor(to)) : clamp(F, clockOf(F, to))
  }
  /** The frame of the other cut to have it start on, so that it's right as it
   *  starts: where the leader will be by the time it's there and going, and
   *  `more` s later; not before the link does. */
  const aim = (l: Link, w: Which, more = 0) => {
    const L = cutOf(lead)
    if (!L) return linkStart(l, w)
    const { rate } = solo[lead]
    const soon = L.video.currentTime + (pace[w].seek + pace[w].start + more) * rate
    let t = Math.max(soon, clockOf(L, linkStart(l, lead)))
    if (!trims()) t = onBeat + Math.ceil((t - onBeat) / (beat0 * rate) - 1e-6) * beat0 * rate
    return linkStart(l, w) + recAt(L, t) - linkStart(l, lead)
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
      return jump(F, w, next, aim(next, w), at)
    }
    cover(w)
    hold(F, w, lastOf(l, w), l)
  }

  const hang = (L: Cut, F: Cut | null, at: number) => {
    // (After turns the other is where it goes already.)
    const moving = follow.is !== 'with' && !relay.on()
    endTurns()
    L.video.pause()
    F?.video.pause()
    waitForBoth(at)
    if (moving) settle(lead)
  }

  /** To where the run up starts. */
  const runUp = (L: Cut) => {
    if (!roll) return
    hush(true)
    phase = 'start'
    since = performance.now()
    asked = 0
    roll.step = 'back'
    roll.offs = []
    const F = cutOf(other(lead))
    const { rate } = solo[lead]
    const t = clamp(L, middle(L, roll.f) - roll.back * rate)
    if (!roll.own || !F) return together(lead, t)
    // Its own player: as far before the picture it's to be on, whatever is there.
    const x = clockOf(F, matchAt(lead, roll.f).frame + 0.5) - (roll.back * rate * L.fps) / F.fps
    to({ [lead]: t, [other(lead)]: clamp(F, x + roll.shift) })
  }
  /** Both wait on what goes together where the leader is. */
  const waitHere = (L: Cut, F: Cut | null, at: number) => {
    const f = Math.floor(now(L))
    hang(L, F, at)
    const t = middle(L, f)
    // (As far as both have film before it.)
    const most = F ? Math.min(t, middle(F, matchAt(lead, f).frame)) / solo[lead].rate - 0.1 : 0
    if (most < 0.7) return
    sure[lead] = true
    roll = { f, back: Math.min(RUN_UP_S * 2 ** Math.min(waits - 1, WAITS - 1), most), most, step: 'stop', own: !turns(), shift: trims() ? 0 : behind * beat0 * solo[lead].rate, offs: [], at }
    together(lead, t)
  }
  /** Running up to it, under its stills. */
  const upTo = (L: Cut, F: Cut | null, at: number, dt: number) => {
    if (!roll) return
    const stop = () => {
      relay.stop()
      L.video.pause()
      F?.video.pause()
      relay.own()
      runUp(L)
    }
    if (loading(lead, L.video, at) || (roll.own && F && loading(other(lead), F.video, at))) return stop()
    if (roll.own) return ownUpTo(L, F, at, stop)
    if (relay.tired()) {
      host.told?.('more players than can be kept in step: the plain way from here')
      plain = true
      roll.own = true
      waits = 1
      return stop()
    }
    relay.tick(at, dt, F && early(F) ? beat * solo[lead].rate * F.fps : 0, Infinity, roll.f)
    const fL = now(L)
    if (fL >= roll.f) hush(false)
    if (fL < roll.f + Math.max(0.5, 0.022 * L.fps)) return
    if (!relay.live() && !relay.sure()) {
      if (fL < roll.f + 1.5) return
      if (waits >= WAITS) {
        host.told?.(`not in step at ${roll.f}: by its own player`)
        roll.own = true
        waits = 0
      }
      waits++
      roll.back = Math.min(roll.most, roll.back * 2)
      host.told?.(`not in step at ${roll.f}: again, from ${roll.back.toFixed(1)} s before`)
      return stop()
    }
    host.told?.(`both go on at ${fL.toFixed(1)}, ${relay.live() ? 'in step' : 'as good as'}`)
    roll = null
    uncover(lead)
    covered[other(lead)] = false
    if (relay.live()) host.uncover(other(lead))
    relay.seen(at)
    ranAt = -Infinity
  }

  /** The same with the other cut's own player. */
  const ownUpTo = (L: Cut, F: Cut | null, at: number, stop: () => void) => {
    const w = other(lead)
    if (!roll) return
    const m = matchAt(lead, roll.f)
    const fL = now(L)
    if (!F || !m.link) return halt()
    // The middle of the last few readings, once both have settled: a clock can
    // be read a frame out now and then, and one such reading decides nothing.
    if (at - roll.at > (trims() ? STEADY_MS : TRUE_MS)) roll.offs = [...roll.offs.slice(-8), now(F) - (m.frame + fL - roll.f)]
    const off = [...roll.offs].sort((a, b) => a - b)[roll.offs.length >> 1] ?? Infinity
    if (fL >= roll.f) hush(false)
    if (fL < roll.f + Math.max(0.5, 0.022 * L.fps)) return
    const right = Math.abs(off) < Math.max(0.6, 0.02 * F.fps) && roll.offs.length > 2 && drawnApart(L, F, m.link) <= 1
    if (!right) {
      if (fL < roll.f + 1.5) return
      if (waits >= WAITS) {
        host.told?.(`never in step at ${roll.f}: both stop on it`)
        pause()
        failed[w] = behindHand = true
        return
      }
      waits++
      // (Its picture behind its clock isn't put right by moving it.)
      if (Math.abs(off) < F.fps) roll.shift -= off / F.fps
      roll.back = Math.min(roll.most, roll.back * 1.5)
      host.told?.(`its own player not in step at ${roll.f}, off ${off.toFixed(2)}: again`)
      return stop()
    }
    host.told?.(`both go on at ${fL.toFixed(1)}, in step, by its own player, off ${off.toFixed(2)}`)
    roll = null
    follow = { is: 'with', link: m.link }
    calm = at
    tries = 0
    left = 0
    uncover(lead)
    uncover(w)
    ranAt = -Infinity
  }
  /** How many frames apart what the two draw is, by what each says it drew; 0
   *  where that can't be gone by. */
  const drawnApart = (L: Cut, F: Cut, l: Link) => {
    const [dL, dF] = [drawnAt[lead], drawnAt[other(lead)]]
    if (dL === null || dF === null || Math.abs(dL - L.video.currentTime) > 0.5 || Math.abs(dF - F.video.currentTime) > 0.5) return 0
    const pL = Math.floor(recAt(L, dL + 0.5 / L.fps))
    const pF = Math.floor(recAt(F, dF + 0.5 / F.fps))
    return Math.abs(pF - linkStart(l, other(lead)) - (pL - linkStart(l, lead)))
  }

  /** The leader plays on, and what goes with it isn't up: for too long? */
  const apart = (L: Cut, at: number) => {
    if (relay.live() || (!relay.on() && follow.is === 'with')) waits = 0
    if (adopted) return false
    let late = 0
    if (relay.on()) late = relay.late(at)
    else if (host.decks && left && follow.is === 'jump') {
      // By its own player: under its still, on its way there.
      const gone = now(L) - linkStart(follow.link, lead)
      const rest = linkEnd(follow.link, lead) - now(L)
      if (gone > 0 && rest >= Math.max(4, 0.15 * L.fps)) late = Math.min(at - left, (gone / (L.fps * solo[lead].rate)) * 1000)
    }
    if (!late || !matchAt(lead, now(L)).runs) return false
    // Just set off, the others are given the time a start takes.
    const most = ranAt > 0 && at - ranAt < JOIN_MS ? JOIN_MS : waits || !relay.on() || relay.near() ? APART_MS : NONE_MS
    if (late <= most * 2 ** Math.min(waits, WAITS)) return false
    waits++
    host.told?.(`both wait: ${Math.round(late)} ms apart, ${waits} in a row`)
    return true
  }

  const run = (at: number, dt: number) => {
    const w = other(lead)
    const L = cutOf(lead)
    const F = cutOf(w)
    if (!L) return halt()
    // Its end, or something else stopped it (another player, the browser).
    if (L.video.paused || L.video.ended) return pause()
    const { rate } = solo[lead]
    if (!roll && relay.on() && relay.tired()) {
      host.told?.('more players than can be kept in step: the plain way from here')
      plain = true
      if (!adopted && matchAt(lead, now(L)).runs) return waitHere(L, F, at)
      endTurns()
      join(lead, rate, solo[lead].shuttled)
      return
    }
    if (roll) return upTo(L, F, at, dt)
    if (relay.on()) {
      if (opening >= 0 && ++opening > DRAWN) unveil()
      if (opening < 0) keepLast(L, F)
      if (loading(lead, L.video, at)) return hang(L, F, at)
      if (apart(L, at)) return waitHere(L, F, at)
      if (F) setOff(L, F)
      const to = host.loopEnd?.(lead) ?? null
      relay.tick(at, dt, F && early(F) ? beat * rate * F.fps : 0, to === null ? Infinity : recAt(L, to))
      if (adopted && !relay.blank() && (relay.live() || !matchAt(lead, now(L)).runs)) adopted = false
      return
    }
    if (loading(lead, L.video, at) || (F && follow.is === 'with' && loading(w, F.video, at))) {
      // One is loading: both wait, and go on together.
      return hang(L, F, at)
    }
    if (!F) {
      // The other has no picture at all (its stream failed, or isn't there
      // yet): the same, unless the leader was taken over playing.
      if (!adopted) hang(L, F, at)
      return
    }
    // On its way for too long, with nothing to show: the leader waits.
    if (F && apart(L, at)) return waitHere(L, F, at)
    if (left && !adopted && at - left > JOIN_MS && !ready(F.video) && matchAt(lead, now(L)).runs) return hang(L, F, at)
    const fL = now(L)
    const base = (rate * L.fps) / F.fps
    const near = follow.is === 'hold' ? null : follow.link
    const m = matchAt(lead, fL, near)
    /** Where the other should be, with how far into the frame. */
    const target = (l: Link, f = fL) => linkStart(l, w) + f - linkStart(l, lead)
    /** Frames the leader plays in this many seconds. */
    const span = (s: number) => s * rate * L.fps
    const learn = pace[w]

    if (opening >= 0 && ++opening > DRAWN) unveil()
    else if (opening >= 0 && follow.is === 'with') return
    keepLast(L, F)
    if (follow.is === 'with') {
      const l = follow.link
      const fF = now(F)
      const last = lastOf(l, w)
      const left = Math.min(last + 1 - fF, linkEnd(l, lead) - fL)
      const scale = Math.max(1, rate)
      // One in passing, for a page held up right through the edit.
      if (!host.without?.('passing') && at - passing > PASSING_MS && left > 1 + 1.3 * dt * rate * F.fps && !F.video.paused) {
        passing = at
        host.grab(w, F.video.currentTime)
      }
      if (left < (4 + early(F)) * scale && !F.video.paused) nearEdge(F, w, last)
      if (!trims() && !F.video.paused) {
        // Safari's engine tells of a frame a frame or two after it's drawn, and
        // never draws one before its clock gets to it. So there what's on screen
        // is copied at each refresh, by the clock, and goes up on the last.
        const next = (1.3 * dt + (early(F) ? beat : 0)) * rate * F.fps
        if (!host.without?.('rolling') && left < 2 + next && last + 1 - fF > 0) {
          host.grab(w, F.video.currentTime)
          grabbed = true
        }
        if (m.link !== l || F.video.ended || left < next) return atEdge(F, w, at)
      }
      // By the clock only if the player doesn't say what it draws: a frame
      // early, as the picture can be a frame ahead.
      const told = edging?.last === last && edging.seen > 0
      if (m.link !== l || F.video.ended || left < (told ? -0.5 : 1 + 1.6 * dt * rate * F.fps)) return atEdge(F, w, at)
      if (F.video.paused) return fF - target(l) <= span(learn.start) ? go(F.video) : undefined
      const off = fF - target(l)
      if (Math.abs(off) > LOST * F.fps * Math.max(1, rate)) return jump(F, w, l, aim(l, w), at)
      keep(L, F, w, off, rate, base)
      return
    }

    if (follow.is === 'hold') {
      if (!pump()) return
      // Something's coming that goes with the leader: be there, ready, under
      // the still.
      const link = m.link && m.runs && m.link !== follow.spent ? m.link : nextLink(links, lead, Math.floor(fL))
      if (link && linkStart(link, lead) - fL < span(1.5)) return jump(F, w, link, aim(link, w), at)
      if (follow.skip && follow.spent) {
        // Through it now: on its last picture, as anywhere there's no match.
        if (fL >= linkEnd(follow.spent, lead)) hold(F, w, m.frame, follow.spent)
        return
      }
      rested(F, w)
      return
    }

    // On its way to where the leader will be.
    const j = follow
    const need = target(j.link)
    if (fL >= linkEnd(j.link, lead)) {
      // The leader has been through it already (a shot shorter than the move).
      if (m.link && m.runs) return jump(F, w, m.link, aim(m.link, w), at)
      return hold(F, w, m.frame)
    }
    if (j.step === 'seek') {
      if (F.video.seeking) return
      if (at - j.since < 4000) {
        // Allowed for as long as they've taken lately at worst: one that comes
        // later than allowed for starts late, and then it's all to do again.
        const s = Math.min(1, (at - j.since) / 1000)
        learn.seek = s > learn.seek ? s : learn.seek + 0.15 * (s - learn.seek)
      }
      j.step = 'ready'
    }
    if (j.step === 'ready') {
      if (!ready(F.video)) {
        // Still loading, and the leader has gone by: further on, then.
        // Further each time: chased a second at a time, a slow stream would
        // never have a piece in before it's asked for another.
        if (need > j.at + span(1)) jump(F, w, j.link, aim(j.link, w, Math.min(6, 0.5 * 2 ** missed++)), at)
        return
      }
      if (!j.first && need + span(learn.start) < j.at) return
      // Too late for the beat it was put there for: put on a later one, a seek,
      // rather than started for nothing.
      if (!trims() && !j.first && need + span(learn.start) > j.at + span(0.4 * beat0)) {
        host.told?.(`late by ${(need + span(learn.start) - j.at).toFixed(2)} f, seek ${learn.seek.toFixed(3)}`)
        return jump(F, w, j.link, aim(j.link, w), at)
      }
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
    if (trims()) {
      if (fF <= Math.floor(j.at) + 0.75 || took < STEADY_MS) return
      if (!j.learnt) {
        // How late or early it got going this time: so much the other way next.
        j.learnt = true
        learn.start = Math.min(0.6, Math.max(-0.1, learn.start - (0.7 * off) / (F.fps * rate)))
      }
    } else {
      // Both clocks running, and no longer parting: that's what it will be.
      const fixed = Math.abs(off - j.was) < 0.1
      j.was = off
      j.still = fixed && fF > j.at + 0.5 ? j.still + 1 : 0
      // (Started together, the leader may not have got going yet.)
      if (j.still < 3 || (j.first && fL <= j.from + 0.5)) return
      j.top = Math.max(j.top, off)
      const beatF = beat0 * F.fps * rate
      if (!host.without?.('truth') && off > j.top - 0.6 * beatF && at - j.since < TRUE_MS) return
      if (!j.learnt) {
        j.learnt = true
        learnBeat(L, F, j, off, rate, learn)
      }
    }
    keep(L, F, w, off, rate, base)
    if (follow !== j) return
    if (fL >= linkStart(j.link, lead) && (j.drawn || took > 500) && (Math.abs(off) < (trims() ? 0.6 : 0.6 + 0.45 * tries) * Math.max(1, rate) || took > 1500)) {
      // All but over already: up for a frame or two, it would only flash by, and
      // the next picture with it. On to its last, and to what comes after.
      if (lastOf(j.link, w) + 1 - fF < Math.max(3, 0.1 * F.fps) * Math.max(1, rate)) return hold(F, w, lastOf(j.link, w), j.link)
      host.told?.(`up, off ${off.toFixed(2)}, ${Math.round(at - left)} ms after`)
      uncover(w)
      left = 0
      missed = 0
      adopted = false
      follow = { is: 'with', link: j.link }
    }
  }

  /** Holding, and drawn: its still can go. */
  const rested = (F: Cut, w: Which) => {
    if (!covered[w] || !ready(F.video) || ++landed <= DRAWN) return
    uncover(w)
    adopted = false
  }

  /** Nothing goes with the leader here: its last matching picture stays. */
  const hold = (F: Cut, w: Which, frame: number, spent?: Link) => {
    F.video.pause()
    setRate(F.video, 1)
    trim = 0
    landed = 0
    edging = null
    tries = 0
    left = 0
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
  /** A start seen through in Safari's engine: off by whole beats if the leader's
   *  beat is known, and then so many fewer or more the next time. */
  const learnBeat = (L: Cut, F: Cut, j: { at: number; first?: boolean }, off: number, rate: number, learn: Pace) => {
    const early = off / (F.fps * rate)
    host.told?.(`${j.first ? 'first ' : ''}start off ${off.toFixed(2)} f, ${(early / beat0).toFixed(2)} beats, behind ${behind}`)
    if (j.first) {
      // How long after the leader it really came: whole beats, of one length or
      // the other.
      const gap = behind * beat0 - early
      const rest = (g: number) => Math.abs(gap - Math.round(gap / g) * g)
      beat0 = BEATS.reduce((x, g) => (rest(g) < rest(x) - 0.002 ? g : x), beat0)
      behind = Math.min(6, Math.max(0, Math.round(gap / beat0)))
    } else {
      // Asked half a beat clear of where it went wrong: a hair either way of the
      // beat, it would be right one time and wrong the next.
      const beats = Math.round(early / beat0)
      if (beats) learn.start = Math.min(0.9, Math.max(0, learn.start - (beats - Math.sign(beats) / 2) * beat0))
    }
    // Where the leader was as this one started: a beat, whatever was thought.
    onBeat = L.video.currentTime - ((now(F) - j.at) / L.fps)
  }
  const again = (F: Cut, w: Which, off: number, rate: number, at: number) => {
    const l = follow.is === 'hold' ? null : follow.link
    if (!l || Math.abs(off) < (0.6 + 0.45 * tries + (follow.is === 'with' ? 0.25 : 0)) * Math.max(1, rate)) return
    host.told?.(`again, off ${off.toFixed(2)} while ${follow.is}`)
    tries++
    jump(F, w, l, aim(l, w), at)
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
    const since = before ? (at - before) / 1000 : 1 / 60
    const dt = Math.min(0.1, since)
    before = at
    // The worst of the last few seconds.
    beat = Math.max(Math.min(HELD_UP, since), beat * Math.exp(-since / 8))
    if (ganged) {
      if (phase === 'start') startBoth(at)
      else if (phase === 'run') run(at, dt)
      else if (solo[lead].dir === -1) back(solo[lead], lead, at)
      else if (resting) {
        if (++resting.n >= REST) restNow()
      } else {
        const there = pump()
        // Quiet for a moment: one is put ready to start with the leader.
        quiet = there && !covered.old && !covered.new ? quiet + 1 : 0
        if (quiet > 8 && turns() && !relay.cued()) {
          lead = heardLead()
          relay.cue(at)
        }
        if (there && (covered.old || covered.new) && ++landed > DRAWN) {
          uncover('old')
          uncover('new')
        }
      }
    } else {
      if (resting && ++resting.n >= REST) restNow()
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
  /** Who'd lead if it were played now (as `begin`). */
  const heardLead = (): Which => {
    if (chosen || !host.muted(active) || host.muted(other(active))) return active
    const c = cutOf(active)
    const m = c && matchAt(active, now(c))
    return m && m.link && m.link[4] === SAME && m.runs ? other(active) : active
  }
  const busy = () =>
    (phase === 'still' && !resume && turns() && !relay.cued()) ||
    phase !== 'still' || solo.old.dir !== 0 || solo.new.dir !== 0 || !settled() || covered.old || covered.new
  const wake = () => {
    if (!raf && !closed) raf = requestAnimationFrame(tick)
  }

  // ── What's told ─────────────────────────────────────────────────────────
  const isPlaying = () => (ganged ? phase !== 'still' || solo[lead].dir !== 0 : solo[active].dir !== 0)
  const shows = (): Record<Which, Shows> => {
    const out: Record<Which, Shows> = { old: 'same', new: 'same' }
    if (!ganged) return out
    for (const w of ['old', 'new'] as const) {
      if (failed[w]) out[w] = behindHand ? 'behind' : 'failed'
      else if (phase === 'start' && performance.now() - since > SAID_MS && !has(w)) out[w] = 'loading'
      // Up on a still from somewhere else until it joins.
      else if (phase === 'run' && w !== lead && (adopted || (left && performance.now() - left > SAID_MS && !has(w)))) out[w] = 'loading'
    }
    if (!mapped || out.old !== 'same' || out.new !== 'same') return out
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
      if (ran) restSoon(active)
    } else {
      const ran = phase === 'run'
      const was = phase !== 'still' || solo[lead].dir !== 0
      const on = roll?.f
      const L = cutOf(lead)
      halt()
      // On the pair that's up, not where they were running up to it from.
      if (on !== undefined && L) together(lead, middle(L, on))
      else if (ran) restSoon(lead)
      else if (was) settle(lead)
    }
    wake()
    tell()
  }
  const playOne = (w: Which, rate: number, shuttled: boolean) => {
    const c = cutOf(w)
    if (!c) return
    solo[w] = { dir: 1, rate, shuttled, last: performance.now() }
    setRate(c.video, rate)
    go(c.video)
    follows(w)
  }
  const play = (rate = 1, shuttled = false) => {
    restNow()
    if (ganged) {
      if (roll) {
        solo[lead] = { ...solo[lead], rate, shuttled }
        const L = cutOf(lead)
        if (L && phase === 'run') setRate(L.video, rate)
      } else if (phase === 'run') {
        // Faster, as it goes.
        solo[lead] = { ...solo[lead], rate, shuttled }
        const [L, F] = [cutOf(lead), cutOf(other(lead))]
        trim = 0
        if (L) setRate(L.video, rate)
        if (L && F) setRate(F.video, (rate * L.fps) / F.fps)
        // Each stood still for a moment as its speed changed.
        offBeat()
        if (relay.on() && L) relay.join(performance.now(), pace[other(lead)].start, matchAt(lead, now(L)).frame)
      } else {
        solo[lead].dir = 0
        begin(rate, shuttled)
      }
    } else {
      playOne(active, rate, shuttled)
    }
    wake()
    tell()
  }
  /** The leader is another, or its clock has been stopped or moved: where it is
   *  in the beat isn't known, and what was known is of no use. */
  const offBeat = () => {
    const L = cutOf(lead)
    if (L) onBeat = L.video.currentTime
  }
  /** `by` is playing: the other cut comes to it, and it isn't touched. */
  const join = (by: Which, rate: number, shuttled: boolean) => {
    const w = other(by)
    lead = by
    offBeat()
    phase = 'run'
    adopted = true
    missed = 0
    trim = 0
    tries = 0
    left = 0
    slow = { old: 0, new: 0 }
    calm = 0
    turned = false
    solo[by] = { dir: 1, rate, shuttled, last: 0 }
    follow = { is: 'hold' }
    follows(by)
    const [L, F] = [cutOf(by), cutOf(w)]
    const m = L && matchAt(by, now(L))
    if (m && turns()) {
      relay.own()
      relay.join(performance.now(), pace[w].start, m.frame)
      return
    }
    if (F && m && (!m.link || !m.runs)) want = { ...want, [w]: middle(F, m.frame) }
    cover(w)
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
      restNow()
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
      restNow()
      failed.old = failed.new = false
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
    scrub: (w: Which, t: number, select = true) => {
      restNow()
      failed.old = failed.new = false
      const back = (x: Which) => (solo[x].dir === 1 ? { rate: solo[x].rate, shuttled: solo[x].shuttled } : null)
      resume ??= {}
      if (ganged) {
        if (resume.old === undefined && resume.new === undefined) {
          resume[w] = back(lead)
          refit()
          halt()
        }
      } else if (resume[w] === undefined) {
        // Each cut dragged goes back to what it was doing itself.
        resume[w] = back(w)
        haltOne(w)
      }
      if (select) {
        active = w
        chosen = false
      }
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
      if (!on) return
      if (ganged) {
        const was = on.old ?? on.new
        if (was) play(was.rate, was.shuttled)
      } else for (const w of ['old', 'new'] as const) if (on[w]) playOne(w, on[w]!.rate, on[w]!.shuttled)
      wake()
      tell()
    },
    /** Take over a picture that's already playing (handed over by another
     *  player) as it is: nothing is done to it, not its place, speed, sound or
     *  play state. It leads; the other cut joins it when it has its picture,
     *  under a still, on the right frame, and until then it plays on alone.
     *  False if it isn't playing: then it's only selected. Call it once the
     *  element is in place (`host.cut`), and `setGang` first if it matters;
     *  independent, only its own transport takes it. */
    adopt: (w: Which): boolean => {
      restNow()
      resume = null
      failed.old = failed.new = false
      active = w
      chosen = false
      const L = cutOf(w)
      if (!L || L.video.paused || L.video.ended) {
        tell()
        return false
      }
      const rate = L.video.playbackRate || 1
      if (!ganged) {
        solo[w] = { dir: 1, rate, shuttled: false, last: performance.now() }
        follows(w)
      } else {
        const f = host.cut(other(w))?.video
        if (f && !f.paused) f.pause()
        refit()
        join(w, rate, false)
      }
      wake()
      tell()
      return true
    },
    /** Each side to a place of its own, stopped: marks, I and O, a change
     *  picked. Ganged with `by`, only that side's place counts and the other
     *  goes with it. */
    put: (places: Partial<Record<Which, number>>, by: Which | null = null, alone = false) => {
      restNow()
      failed.old = failed.new = false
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
      const start = loopStart(c, t)
      if (!ganged) {
        c.video.currentTime = start
        return
      }
      const { rate, shuttled } = solo[lead]
      const there = preset === start
      halt()
      active = w
      if (there) sure.old = sure.new = false
      // Each shows its picture from there as soon as it has it, one before the
      // other: a pair that goes together stays up until both do.
      if (keptFor(w, t)) {
        for (const x of ['old', 'new'] as const) {
          host.putKept?.(x)
          covered[x] = true
        }
        grabbed = false
        landed = 0
      } else {
        cover('old')
        cover('new')
      }
      round = true
      together(w, start)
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
      restNow()
      if (roll) pause()
      resume = null
      failed.old = failed.new = false
      if (on) {
        // The other cut comes to the selected one, which goes on as it is.
        const { dir, rate, shuttled } = solo[active]
        const w = other(active)
        const L = cutOf(active)
        haltOne(w)
        ganged = true
        lead = active
        chosen = false
        refit()
        if (dir === 1 && L) join(active, rate, shuttled)
        else if (dir !== -1) settle(active)
      } else {
        const going = phase !== 'still'
        const live = relay.live()
        endTurns()
        const { dir, rate, shuttled } = solo[lead]
        const w = other(lead)
        const F = cutOf(w)
        const on = going && follow.is === 'with' && !live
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
        if (live && F) {
          // Its own player goes on from where the one on screen had got to.
          solo[w] = { dir: 1, rate, shuttled: false, last: at }
          const t = want[w]
          want = { ...want, [w]: undefined }
          if (t !== undefined) F.video.currentTime = t
          go(F.video)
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
      if (closed) return
      tell()
      wake()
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
      relay.stop()
    },
  }
}

export type Transport = ReturnType<typeof makeTransport>
