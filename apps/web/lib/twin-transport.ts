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
import { shortAudioBuffers, warmingAudioClock } from './playback-latency'
import { isWebKitOnly } from '@/lib/hls-bandwidth'
import { canFollowFrames, requestFrame } from '@/lib/video-frames'

export interface Cut {
  assetId?: string
  versionId?: string | null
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
  /** A single pair of loop-in stills, independent of edit-edge stills. */
  loopStart?: (w: Which) => number | null
  snapshot?: (w: Which) => (() => void) | null
  changed: (s: TwinState) => void
  /** Small errors are made up by speed (see `keep`); false: only by moving
   *  again, under a still. */
  trims?: () => boolean | undefined
  /** What it does and why, for the preview's lab and for tests. */
  told?: (what: string) => void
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
 *  tries afresh. */
export type Shows = Match['what'] | 'loading' | 'failed'

const RATES = [1, 2, 4, 8]
const faster = (r: number) => RATES.find((x) => x > r) ?? RATES[RATES.length - 1]

/** Off by more than this, in frames: brought back. By less than that: right. */
const OFF = 0.3
const RIGHT = 0.06
/** ...and in seconds, for the quicker rates: less than this isn't chased. */
const SLACK = 0.008
/** The most a side's speed is changed to bring it back: silent and visibly
 *  off, or silent with a small correction. */
const HARD = 0.25
const SOFT = 0.05
/** Under its still, where nobody sees it. */
const HIDDEN = 0.5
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
  | { is: 'jump'; link: Link; at: number; step: 'seek' | 'ready' | 'run'; since: number; drawn: boolean; learnt: boolean; was: number; still: number; first?: boolean; prepared?: boolean; preroll?: boolean; presented?: number; paired?: number; pairs?: number; from: number; top: number }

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
  const first = (): Pace => ({ start: isWebKitOnly() ? 0.29 : 0.06, seek: 0.1 })
  const pace: Record<Which, Pace> = { old: first(), new: first() }
  /** Ganged: `start` waits for both, then `run`. */
  let phase: 'still' | 'start' | 'run' = 'still'
  let since = 0
  /** Times the pictures waited for were asked for again. */
  let asked = 0
  /** Which never came. */
  const failed: Record<Which, boolean> = { old: false, new: false }
  /** When it left for where it goes with the leader; 0 when it's there. */
  let left = 0
  /** Times the leader had gone by before it had its picture. */
  let missed = 0
  /** Taken over as it played, and the other cut hasn't joined it yet: it plays
   *  on, whatever the other has to do. */
  let adopted = false
  /** Stopped, and the last frame may not have been drawn yet. */
  let resting: { by: Which; n: number } | null = null
  let follow: Follow = { is: 'hold' }
  let trim = 0
  let trimOwner: Which | null = null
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
  // A loop restart seeks both players. Keep the outgoing pictures up until
  // both seeks have landed and the first pair can be revealed together.
  let restart: { cached: boolean; leader: boolean; follower: boolean; painted: boolean } | null = null
  let hideLeaderFor = 0
  let savedPair: { matches: () => boolean; show: () => void } | null = null
  const looping = () => host.loopStart?.(lead) != null
  // A repeated, buffered seek needs less lead time than a cold edit. Start
  // one audio beat closer, then learn per side without retuning normal play.
  const warm = (): Pace => ({ start: 0.29 - BEATS[0], seek: 0.1 })
  const loopPace = { old: warm(), new: warm() }
  // Keep estimates learned on the interactive clock separate. After
  // idle, WebKit may fall back to the longer media clock on the next play.
  const quickPace: Record<Which, Pace> = { old: { start: 0.06, seek: 0.1 }, new: { start: 0.06, seek: 0.1 } }
  const timing = (w: Which) => trims() ? quickPace[w] : savedPair && looping() ? loopPace[w] : pace[w]
  /** The time of the picture each last drew, playing, s. */
  const lag: Record<Which, { at:number; frames:number; count:number } | null> = {old:null,new:null}
  const drawnAt: Record<Which, number | null> = { old: null, new: null }
  const following: Record<Which, number> = { old: 0, new: 0 }
  /** To be drawn afresh, even if its clock is there already. */
  const sure: Record<Which, boolean> = { old: false, new: false }
  /** A still has been taken and not put up yet. */
  let grabbed = false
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
  // At the start of a freshly fetched segment, backing up even one frame
  // can fetch the preceding segment and hold both cuts. Prefer the existing
  // forward offset only when it is already in the same buffered interval.
  const coldBackstep = (v: HTMLVideoElement, before: number, after: number) => {
    const ranges = v.buffered
    for (let i = 0; i < ranges?.length; i++) {
      const start = ranges.start(i)
      if (start <= v.currentTime && after < ranges.end(i)) return before < start
    }
    return false
  }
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
  const early = (F: Cut) => Math.min(3, Math.max(0, Math.ceil(beat * F.fps * Math.max(1, F.video.playbackRate) - 0.7)))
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
  const pump = (finalScrub = false) => {
    if (want.old === undefined && want.new === undefined) return true
    const cuts = { old: cutOf('old'), new: cutOf('new') }
    if (cuts.old?.video.seeking || cuts.new?.video.seeking) {
      // Coalesce drag samples. On release, supersede an obsolete seek
      // with the final pair instead of waiting for an unrelated segment.
      // keepSeeks handles a superseded seek WebKit loses at completion.
      if (!finalScrub || !cuts.old || !cuts.new || want.old === undefined || want.new === undefined) return false
    }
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

  let cancelOpening: (() => void) | null = null
  const halt = () => {
    cancelOpening?.()
    phase = 'still'
    restart = null
    hideLeaderFor = 0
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
    if (!on) { drawnAt[by] = null; lag[by] = null }
    if (!v || !canFollowFrames(v)) return
    const mine = ++following[by]
    const seen = (_n: number, meta: { mediaTime: number }) => {
      if (mine !== following[by] || closed) return
      // Track persistent differences between the presentation and media
      // clocks. Discard startup, seek and stall samples.
      const side = cutOf(by)
      if (side?.video === v && ganged && trims() && !v.paused && !v.seeking) {
        const frames = (v.currentTime - meta.mediaTime) * side.fps
        lag[by] = presentationLag(lag[by], _n, frames)
      }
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
  let opening: Follow | null = null
  // If a decoder runs dry, its partner can run ahead and jump back on
  // refill. Park the pair on short clocks while both frames are
  // still available. Never wait indefinitely for a gap in a playlist.
  let bufferWait: HTMLVideoElement | null = null
  let nextBufferCheck = 0
  const nearBufferEnd = (v: HTMLVideoElement) => {
    const ranges = v.buffered
    const t = v.currentTime
    for (let i = 0; i < ranges.length; i++) {
      const end = ranges.end(i)
      if (ranges.start(i) <= t && t <= end) return end < v.duration - 0.3 && end - t < 0.14
    }
    return false
  }
  let alignOnRecovery = false
  const waitForBoth = (at: number) => {
    alignOnRecovery = false
    bufferWait = null
    cancelOpening?.()
    opening = null
    phase = 'start'
    since = at
    asked = 0
    left = 0
    failed.old = failed.new = false
  }

  /** Both have their picture: off they go. */
  const startBoth = (at: number) => {
    grabbed = false
    edging = null
    const L = cutOf(lead)
    const F = cutOf(other(lead))
    const landedBoth = pump()
    if (!L || !F || !landedBoth || !ready(L.video) || !ready(F.video)) {
      if (at - since < RETRY_MS * (asked + 1)) return
      if (asked < RETRIES) {
        // Asked for again, where it is: that has the loader look afresh.
        asked++
        for (const w of ['old', 'new'] as const) {
          const c = cutOf(w)
          if (restart) restart.cached = false
          if (c && !ready(c.video)) c.video.currentTime = clamp(c, (want[w] ?? c.video.currentTime) + 2e-3)
        }
        return
      }
      const missing = { old: !has('old'), new: !has('new') }
      halt()
      Object.assign(failed, missing)
      return
    }
    if (at - since < 180 && warmingAudioClock()) return
    if (bufferWait) {
      if (at - since < RETRY_MS / 2 && nearBufferEnd(bufferWait)) return
      bufferWait = null
      nextBufferCheck = at + 300
    }
    if (alignOnRecovery) {
      alignOnRecovery = false
      settle(lead)
      if (!pump()) return
    }
    // The audio context can switch to short buffers during the covered
    // opening seek. Undo the old beat offset before exposing the follower.
    if (opening && trims()) {
      cancelOpening?.()
      opening = null
      landed = 0
      settle(lead)
      return
    }
    const start = host.loopStart?.(lead)
    if (!savedPair?.matches()) savedPair = null
    const capture = !savedPair && host.snapshot && start != null &&
      Math.floor(now(L)) === Math.floor(recAt(L, start) + 0.01) && Math.floor(now(F)) === matchAt(lead, now(L)).frame
    const m = matchAt(lead, now(L))
    const cached = savedPair && restart?.cached && start != null &&
      Math.floor(now(L)) === Math.floor(recAt(L, start) + 0.01) && Math.floor(now(F)) === m.frame
    // WebKit can report the requested time before painting. Keep the full
    // still guard there, but overlap it with startup of the audio clock.
    const overlap = cached && !trims() && m.link && m.runs
    const presented = cached && restart?.painted
    if (restart?.leader && restart.follower) restart.painted = true
    // The pre-roll remains covered until its own frame callback, so it
    // needs no extra paint delay before starting the two decoders.
    const hiddenStart = opening === follow && follow.is === 'jump' && follow.preroll &&
      !covered[lead] && !capture && !restart
    if (!hiddenStart && !overlap && !presented && (covered.old || covered.new || capture) && ++landed <= DRAWN) return
    if (capture) {
      const old = host.snapshot?.('old')
      const next = host.snapshot?.('new')
      const by = lead, map = links
      const otherStart = host.loopStart?.(other(by))
      const signature = (c: Cut) => JSON.stringify([c.assetId, c.versionId, c.startFrame, c.frameOffset, c.fps,
        c.pictureFps, c.video.currentSrc, c.video.videoWidth, c.video.videoHeight])
      const a = signature(L), b = signature(F)
      if (old && next) savedPair = {
        matches: () => {
          const l = cutOf(by), f = cutOf(other(by))
          return by === lead && start === host.loopStart?.(by) && otherStart === host.loopStart?.(other(by)) && map === links &&
            !!l && !!f && L.video === l.video && F.video === f.video &&
            signature(l) === a && signature(f) === b
        },
        show: () => { old(); next() },
      }
    }
    // Prepare the silent player's audio-beat offset under its still before
    // releasing the audible cut. Never run the leader through a cold seek.
    const { rate } = solo[lead]
    const prepared = opening === follow && follow.is === 'jump' && follow.link === m.link
    if (!prepared && !restart && !trims() && m.runs && m.link && rate === 1 &&
        host.muted(other(lead)) && !L.video.ended) {
      const w = other(lead)
      // Give WebKit's earlier audio slot to the muted player. It can run
      // into the selected frame behind its still instead of skipping ahead.
      const pair = linkStart(m.link, w) + now(L) - linkStart(m.link, lead)
      const offset = behind * beat0 * L.fps
      const before = pair - offset
      const preroll = behind === 1 && before >= linkStart(m.link, w) && clockOf(F, before) >= 0 &&
        lastOf(m.link, w) - pair > Math.max(4, F.fps * 0.2) && canFollowFrames(F.video) && canFollowFrames(L.video) &&
        !(pair + offset <= lastOf(m.link, w) && coldBackstep(F.video, clockOf(F, before), clockOf(F, pair + offset)))
      const target = preroll ? before : pair + offset
      if (target <= lastOf(m.link, w)) {
        jump(F, w, m.link, target, at)
        opening = follow
        if (opening.is === 'jump') opening.preroll = preroll
        if (preroll && typeof F.video.removeEventListener === 'function') {
          // A busy timeline can delay the next animation tick well past
          // seeked. The target picture is already covered. Start on the
          // first ready event, preserving all the normal readiness checks.
          const pending = opening
          const arrive = () => {
            if (closed || !ganged || phase !== 'start' || opening !== pending ||
                covered[lead] || restart || !ready(L.video) || !ready(F.video) ||
                cutOf(lead)?.video !== L.video || cutOf(w)?.video !== F.video) return
            cancelOpening?.()
            startBoth(performance.now())
          }
          const events = ['seeked', 'canplay'] as const
          for (const event of events) F.video.addEventListener(event, arrive)
          cancelOpening = () => {
            for (const event of events) F.video.removeEventListener(event, arrive)
            cancelOpening = null
          }
        }
        return
      }
    }
    cancelOpening?.()
    opening = null
    const wasRestart = !!restart
    restart = null
    if (overlap) hideLeaderFor = DRAWN
    else {
      uncover(lead)
      if (wasRestart) uncover(other(lead))
    }
    phase = 'run'
    trim = 0
    slow = { old: 0, new: 0 }
    calm = performance.now() + runsIn()
    turned = false
    tries = 0
    setRate(L.video, rate)
    if (m.link && m.runs) {
      setRate(F.video, (rate * L.fps) / F.fps)
      const w = other(lead)
      if (!trims()) {
        // WebKit normally starts the second player one audio beat later.
        // Without room for hidden pre-roll, keep the forward compensation.
        onBeat = L.video.currentTime
        if (prepared && follow.is === 'jump' && follow.preroll) go(F.video)
        go(L.video)
        follows(lead)
        if (prepared && follow.is === 'jump') {
          follow.first = true
          follow.prepared = true
          left = at
          run(at, 0)
          return
        }
        jump(F, w, m.link, linkStart(m.link, w) + now(L) + behind * beat0 * rate * L.fps - linkStart(m.link, lead), at)
        ;(follow as { first?: boolean }).first = true
        return
      }
      follows(w)
      follow = { is: 'with', link: m.link }
      if (covered[w]) uncover(w)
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

  // A jump or hold can discard the tracking state before the next rate
  // correction. Restore both clocks while we still know a trim is active.
  const endCorrection = () => {
    if (trim) {
      const L = cutOf(lead), F = cutOf(other(lead))
      const rate = solo[lead].rate
      if (L) setRate(L.video, rate)
      if (L && F) setRate(F.video, (rate * L.fps) / F.fps)
    }
    trim = 0
    trimOwner = null
    turned = false
    lag.old = lag.new = null
  }
  let switchedAt = -Infinity
  const soundChanging = () => {
    endCorrection()
    switchedAt = performance.now()
    calm = switchedAt + STEADY_MS
  }

  /** Off to frame `at` of its cut, in `link`, with its last picture kept up. */
  const jump = (F: Cut, w: Which, link: Link, at: number, t: number) => {
    endCorrection()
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
    host.told?.(`to ${to.toFixed(2)} from ${follow.is}, leader ${now(cutOf(lead) ?? F).toFixed(2)}, tries ${tries}, seek ${timing(w).seek.toFixed(3)} start ${timing(w).start.toFixed(3)}`)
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
    const soon = L.video.currentTime + (timing(w).seek + timing(w).start + more) * rate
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
    const moving = follow.is !== 'with'
    L.video.pause()
    F?.video.pause()
    waitForBoth(at)
    // A stalled follower can have stopped several frames before the
    // leader. Short-buffer playback has no pre-roll to realign it.
    // Do not seek into the missing segment. WebKit can briefly draw
    // the preceding keyframe when that pending seek is fulfilled.
    if (moving) settle(lead)
    else alignOnRecovery = trims()
  }

  const revealStart = (w: Which, link: Link) => {
    uncover(w)
    left = 0
    missed = 0
    // Give moving clocks time to settle before re-seeking on a cold start.
    calm = performance.now() + runsIn()
    follow = { is: 'with', link }
  }

  const run = (at: number, dt: number) => {
    const w = other(lead)
    const L = cutOf(lead)
    const F = cutOf(w)
    if (!L) return halt()
    // Its end, or something else stopped it (another player, the browser).
    if (L.video.paused || L.video.ended) return pause()
    const { rate } = solo[lead]
    // A sound change can land during a correction, even while keep()
    // is waiting for the clocks to settle. Never inherit the silent rate.
    if (trim && trimOwner && !host.muted(trimOwner)) soundChanging()
    if (F && follow.is === 'with' && trims() && at >= nextBufferCheck) {
      nextBufferCheck = at + 50
      const dry = nearBufferEnd(F.video) ? F.video : nearBufferEnd(L.video) ? L.video : null
      if (dry) {
        hang(L, F, at)
        // Parked before starvation: neither clock has moved on alone.
        // Seeking again here can replay the frame before the pause.
        alignOnRecovery = false
        bufferWait = dry
        return
      }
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
    if (left && !adopted && at - left > JOIN_MS && !ready(F.video) && matchAt(lead, now(L)).runs) return hang(L, F, at)
    const fL = now(L)
    const base = (rate * L.fps) / F.fps
    const near = follow.is === 'hold' ? null : follow.link
    const m = matchAt(lead, fL, near)
    /** Where the other should be, with how far into the frame. */
    const target = (l: Link, f = fL) => linkStart(l, w) + f - linkStart(l, lead)
    /** Frames the leader plays in this many seconds. */
    const span = (s: number) => s * rate * L.fps
    const learn = timing(w)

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
      const lLag = lag[lead], fLag = lag[w]
      // Only steer a silent follower in the middle of a matched run.
      // Edge guards, loop anchors and seek targets always use raw clocks.
      // During rapid A/B comparisons rely on the clocks. A decoder's
      // measured delay before a sound change is a poor predictor afterwards.
      const bias = at - switchedAt >= 1000 && rate === 1 && trims() && host.muted(w) && left > F.fps * 0.35 &&
        lLag && fLag && Math.min(lLag.count, fLag.count) >= 5 && at - Math.min(lLag.at,fLag.at) < 120
        ? Math.max(-0.55, Math.min(0.55, fLag.frames-lLag.frames)) : 0
      keep(L, F, w, off - bias, rate, base)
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
      if (!j.preroll) go(F.video)
      if (canFollowFrames(F.video)) {
        const first = F.video.currentTime
        const seen = (_n: number, meta: { mediaTime: number }) => {
          if (closed || phase !== 'run' || follow !== j) return
          if (F.video.currentTime > first && meta.mediaTime >= first - 1 / F.fps) {
            j.drawn = true
            j.presented = meta.mediaTime
          }
          // At the original frame the live picture replaces an identical
          // still. Do this in the presentation callback, before the next paint.
          if (j.preroll && j.drawn && !L.video.paused && ready(L.video) &&
              Math.round(recAt(F, meta.mediaTime)) === target(j.link, Math.floor(j.from)) &&
              Math.abs(now(L) - j.from) <= 1 + beat0 * L.fps) {
            revealStart(w, j.link)
            return
          }
          if (!j.drawn || ((looping() || j.prepared) && !trims())) requestFrame(F.video, seen)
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
      // For a pre-positioned start we know the seek completed before
      // either play call. Lift the still as soon as both decoders present
      // the same moving pair. Never calibrate from startup clocks.
      const leadTime = drawnAt[lead]
      if (j.prepared && j.presented != null && leadTime != null &&
          lastOf(j.link, w) - fF > Math.max(3, F.fps * 0.1)) {
        const a = Math.round(recAt(L, leadTime))
        const b = Math.round(recAt(F, j.presented))
        // A startup clock can read one audio buffer ahead of its picture.
        const fresh = 1.5 + beat0 * L.fps
        const moving = j.preroll ? a >= Math.floor(j.from) : a > j.from
        if (moving && b >= Math.floor(j.at) && b === target(j.link, a) &&
            Math.abs(a - fL) <= fresh && Math.abs(b - fF) <= fresh) {
          revealStart(w, j.link)
          return
        }
      }
      // Both clocks running, and no longer parting: that's what it will be.
      const fixed = Math.abs(off - j.was) < 0.1
      j.was = off
      j.still = fixed && fF > j.at + 0.5 ? j.still + 1 : 0
      // (Started together, the leader may not have got going yet.)
      if (j.still < 3 || (j.first && fL <= j.from + 0.5)) return
      j.top = Math.max(j.top, off)
      const beatF = beat0 * F.fps * rate
      if (!host.without?.('truth') && off > j.top - 0.6 * beatF && took < TRUE_MS) {
        // During a short loop the normal clock settling period can swallow
        // the whole shot. Require three consecutive, freshly presented pairs
        // inside this link before releasing the still early. Never learn the
        // audio beat from these early clocks.
        const shown = drawnAt[lead]
        if (!looping() || shown === null || shown <= 0 || !j.presented || Math.abs(off) > 0.45) return
        const a = Math.floor(recAt(L, shown + 0.5 / L.fps))
        const b = Math.floor(recAt(F, j.presented + 0.5 / F.fps))
        if (b <= j.at || a < linkStart(j.link, lead) || a >= linkEnd(j.link, lead) || b !== target(j.link, a) ||
            Math.abs(a - fL) > 1.5 || Math.abs(b - fF) > 1.5) return
        const prior = j.paired
        if (prior === a) return
        j.paired = a
        j.pairs = prior !== undefined && a === prior + 1 ? (j.pairs ?? 0) + 1 : 1
        if (j.pairs < 3) return
        j.learnt = true
        calm = j.since + TRUE_MS
      }
      if (!j.learnt) {
        j.learnt = true
        if (!j.preroll) learnBeat(L, F, j, off, rate, learn)
      }
    }
    keep(L, F, w, off, rate, base)
    if (follow !== j) return
    if (fL >= linkStart(j.link, lead) && (j.drawn || took > 500) && (Math.abs(off) < (trims() ? 0.6 : 0.6 + 0.45 * tries) * Math.max(1, rate) || took > 1500)) {
      // All but over already: up for a frame or two, it would only flash by, and
      // the next picture with it. On to its last, and to what comes after.
      if (lastOf(j.link, w) + 1 - fF < Math.max(3, 0.1 * F.fps) * Math.max(1, rate)) return hold(F, w, lastOf(j.link, w), j.link)
      host.told?.(`up, off ${off.toFixed(2)}, ${Math.round(at - left)} ms after`)
      if (shortAudioBuffers()) endCorrection()
      uncover(w)
      left = 0
      missed = 0
      adopted = false
      if (trims()) follows(w)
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
    endCorrection()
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
  const trims = () => host.trims?.() ?? (!isWebKitOnly() || shortAudioBuffers())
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
    // Changing playbackRate on a visible WebKit pane can cost several
    // pictures even for a tiny correction. Use its covered realignment
    // once visible. A hidden decoder can still catch up at speed.
    if (!trims() || (shortAudioBuffers() && follow.is === 'with')) return again(F, w, off, rate, at)
    const scale = Math.max(1, rate)
    const quiet = host.muted(w) ? w : host.muted(lead) ? lead : null
    if (!quiet) return
    const mine = quiet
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
    const most = covered[w] && quiet === w ? HIDDEN : Math.abs(off) > scale ? HARD : SOFT
    const by = Math.min(most, Math.max(0.01, Math.abs(over) / (F.fps * 0.3 * scale)))
    // Set once and left, unless it turns out to need a good deal more.
    if (Math.abs(trim) > by / 1.5) return
    trimOwner = mine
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
    // The worst of the last few seconds.
    beat = Math.max(dt, beat * Math.exp(-dt / 4))
    if (savedPair && !looping()) savedPair = null
    if (ganged) {
      if (phase === 'start') startBoth(at)
      else if (phase === 'run') {
        if (hideLeaderFor && --hideLeaderFor === 0) uncover(lead)
        run(at, dt)
      }
      else if (solo[lead].dir === -1) back(solo[lead], lead, at)
      else if (resting) {
        if (++resting.n >= REST) restNow()
      } else {
        const there = pump()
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
  const busy = () =>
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
      if (failed[w]) out[w] = 'failed'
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
      halt()
      if (ran) restSoon(lead)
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
      if (phase === 'run') {
        // Faster, as it goes.
        solo[lead] = { ...solo[lead], rate, shuttled }
        const [L, F] = [cutOf(lead), cutOf(other(lead))]
        trim = 0
        if (L) setRate(L.video, rate)
        if (L && F) setRate(F.video, (rate * L.fps) / F.fps)
        // Each stood still for a moment as its speed changed.
        offBeat()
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
    if (F && m && (!m.link || !m.runs)) want = { ...want, [w]: middle(F, m.frame) }
    cover(w)
  }
  /** Which side a pair of places is led by. */
  const heard = (): Which => (!host.muted('new') ? 'new' : !host.muted('old') ? 'old' : 'new')

  return {
    soundChanging,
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
        pump(true)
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
      if (!ganged) {
        c.video.currentTime = clamp(c, t)
        return
      }
      const { rate, shuttled } = solo[lead]
      halt()
      active = w
      const follower = other(w)
      const f = cutOf(follower)
      if (!f) together(w, clamp(c, t))
      else {
        // Both clocks start equally far into their frames. Seeking one to a
        // boundary and the other to mid-frame makes one turn over first.
        const frame = Math.floor(recAt(c, clamp(c, t)) + 0.01)
        const m = matchAt(w, frame)
        const cached = w === lead && !!savedPair?.matches() && host.loopStart?.(w) === t
        if (cached && savedPair) {
          savedPair.show()
          host.cover('old')
          host.cover('new')
          covered.old = covered.new = true
        } else {
          cover('old')
          cover('new')
        }
        landed = 0
        const pair = { cached, leader: false, follower: false, painted: false }
        restart = pair
        if (cached && trims()) {
          const track = (cut: Cut, expected: number, side: 'leader' | 'follower') => {
            if (!canFollowFrames(cut.video)) return
            requestFrame(cut.video, (_, meta) => {
              if (restart !== pair || closed) return
              if (meta.mediaTime > 0 && Math.floor(recAt(cut, meta.mediaTime) + 0.25) === expected) pair[side] = true
              else track(cut, expected, side)
            })
          }
          track(c, frame, 'leader')
          track(f, m.frame, 'follower')
        }
        const inside = Math.min(0.1, 0.003 * c.fps)
        to({ [w]: clamp(c, clockOf(c, frame + inside)), [follower]: clamp(f, clockOf(f, m.frame + inside)) })
      }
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
        const { dir, rate, shuttled } = solo[lead]
        const w = other(lead)
        const F = cutOf(w)
        const on = going && follow.is === 'with'
        const at = performance.now()
        if (hideLeaderFor) uncover(lead)
        hideLeaderFor = 0
        ganged = false
        savedPair = null
        restart = null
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
      cancelOpening?.()
      savedPair = null
      closed = true
      cancelAnimationFrame(raf)
      raf = 0
    },
  }
}

export type Transport = ReturnType<typeof makeTransport>


type LagSample = { at:number; frames:number; count:number }
export function presentationLag(last:LagSample|null, at:number, frames:number):LagSample|null {
  if (!Number.isFinite(frames) || Math.abs(frames)>2) return null
  if (!last || at-last.at>120 || at<=last.at) return {at,frames,count:1}
  return {at,frames:last.frames*0.8+frames*0.2,count:last.count+1}
}
