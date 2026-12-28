import type Hls from 'hls.js'
import type { Events, Fragment } from 'hls.js'

/**
 * Staying sharp as a shot starts (fork).
 *
 * Playing from just before a segment ends leaves a fraction of a second to
 * load the next one, and hls.js then takes the best rung it expects to have
 * in time. It expects a segment to be as big as the rung's peak (the master's
 * BANDWIDTH); ours are constant quality, and most are a fraction of that. On
 * a feature: 0.19 s left, 183 Mbps measured, the last 1080p segment loaded in
 * 62 ms, and it went to 360p for the start of the shot.
 *
 * So while little is loaded ahead, the rung is kept if that's likely to be in
 * time, going by what its last segments really took:
 *
 * - The slowest of them has to fit, with room to spare. How much depends on
 *   the connection: half as much again, but only a tenth once it's proven
 *   fast (enough loads, every one a small part of a segment's length). There
 *   the next load coming in a moment late is taken over two seconds of a
 *   soft picture.
 * - Or stepping down wouldn't be quicker: a softer rung not played yet needs
 *   its playlist first, which on a feature took longer (0.3 s) than the
 *   segment it was to save time on.
 *
 * Otherwise hls.js decides, as before; and its own switch down for a load
 * that is running late still works.
 */

/** How many of a rung's latest loads are looked at: the slowest counts. */
const LOADS = 6
/** Room over the slowest of them. */
const SPARE = 1.5
/** ...on a connection proven fast: this many loads, each within this part of
 *  a segment's length (a quarter: four times faster than it plays). */
const PROVEN = 4
const FAST = 0.25
const SPARE_FAST = 1.1
/** ...and how late the next may be there, ms: two frames or so. */
const LATE_FAST = 100
/** With this many segments ahead hls.js goes by the average size itself. */
const SHORT = 2

export interface Rung {
  /** Loaded ahead once this segment is in, s. */
  ahead: number
  /** A segment's length, s. */
  segment: number
  /** What the rung's latest segments took to load, ms. */
  took: readonly number[]
  /** What stepping down costs before its segment can even be asked for, ms:
   *  a playlist, when no softer rung has its own yet; else 0. */
  before?: number
  /** The least a segment of a softer rung can take, ms: an answer from the server. */
  answer?: number
}

/** Whether to keep the rung for the next segment. */
export function keepsRung({ ahead, segment, took, before = 0, answer = 0 }: Rung): boolean {
  if (!took.length || !(ahead > 0) || ahead >= SHORT * segment) return false
  const slowest = Math.max(...took)
  const left = ahead * 1000
  const fast = took.length >= PROVEN && slowest <= FAST * segment * 1000
  if (slowest * (fast ? SPARE_FAST : SPARE) < left + (fast ? LATE_FAST : 0)) return true
  // Late either way: the sharp one, if it's no later.
  return before > 0 && slowest <= before + answer
}

export function holdTheRung(
  video: HTMLVideoElement,
  hls: Hls,
  E: typeof Events,
  /** On Auto: a rung picked by hand is kept anyway. */
  auto: () => boolean,
): void {
  let level = -1
  let took: number[] = []
  let playlist = 0
  // A playlist's own load, the time a softer rung's will take: they're the
  // same length, whatever the rung.
  hls.on(E.LEVEL_LOADED, (_e, { stats }) => {
    const { start, end } = stats.loading
    if (end > start) playlist = end - start
  })
  // After hls.js's own listener, which has just cleared what it will load
  // next, and before it asks.
  const onLoaded = (_e: Events.FRAG_LOADED, { frag }: { frag: Fragment }) => {
    if (frag.type !== 'main' || frag.sn === 'initSegment' || frag.stats.aborted) return
    if (frag.level !== level) {
      level = frag.level
      took = []
    }
    const { start, first, end } = frag.stats.loading
    if (end > start) took = [...took, end - start].slice(-LOADS)
    // What's left once this one is in: to its end, from where the video is.
    const t = video.currentTime
    if (!auto() || t < frag.start || t >= frag.end) return
    const ready = hls.levels.some((l, i) => i < level && l.details)
    if (
      keepsRung({
        ahead: frag.end - t,
        segment: frag.duration,
        took,
        before: level > 0 && !ready ? playlist : 0,
        answer: Math.max(0, first - start),
      })
    ) {
      hls.nextAutoLevel = level
    }
  }
  // Until hls.js is destroyed with its stream.
  hls.on(E.FRAG_LOADED, onLoaded)
}
