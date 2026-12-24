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
 * So while little is loaded ahead, the rung is kept if what its last segments
 * really took to load fits in the time left, with half as much again to
 * spare. Otherwise hls.js decides, as before; and its own switch down for a
 * load that is running late still works.
 */

/** How many of a rung's latest loads are looked at: the slowest counts. */
const LOADS = 4
/** Room over the slowest of them. */
const SPARE = 1.5
/** With this many segments ahead hls.js goes by the average size itself. */
const SHORT = 2

/** Whether to keep the rung for the next segment. `took`: its latest loads, ms. */
export function keepsRung(aheadS: number, segmentS: number, took: readonly number[]): boolean {
  if (!took.length || !(aheadS > 0) || aheadS >= SHORT * segmentS) return false
  return Math.max(...took) * SPARE < aheadS * 1000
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
  // After hls.js's own listener, which has just cleared what it will load
  // next, and before it asks.
  const onLoaded = (_e: Events.FRAG_LOADED, { frag }: { frag: Fragment }) => {
    if (frag.type !== 'main' || frag.sn === 'initSegment' || frag.stats.aborted) return
    if (frag.level !== level) {
      level = frag.level
      took = []
    }
    const { start, end } = frag.stats.loading
    if (end > start) took = [...took, end - start].slice(-LOADS)
    // What's left once this one is in: to its end, from where the video is.
    const t = video.currentTime
    if (!auto() || t < frag.start || t >= frag.end) return
    if (keepsRung(frag.end - t, frag.duration, took)) hls.nextAutoLevel = level
  }
  // Until hls.js is destroyed with its stream.
  hls.on(E.FRAG_LOADED, onLoaded)
}
