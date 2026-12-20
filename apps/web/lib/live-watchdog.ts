/**
 * Frozen-stream watchdog for the Live Room (fork).
 *
 * A connection can stay "connected" while the picture is dead: the route
 * died quietly, MediaMTX's reader stalled, the decoder wedged, or the
 * browser stopped reporting. The player then shows a still frame forever.
 * Each second-or-so sample says what the connection's statistics show, and
 * each signal is judged against the last time it moved:
 *
 *  - picture: the program's video bytes stand still (sound may go on);
 *  - decode: video bytes keep coming but no frames are decoded (only when
 *    the tab is visible: hidden tabs may legitimately stop decoding);
 *  - missing: the server said it would send a picture, yet no video
 *    statistics ever appear (after a grace for the first frames);
 *  - nostats: no statistics at all for a long while (getStats failing);
 *  - all: nothing at all moving, sound included.
 *
 * A camera that's off on purpose still sends sound, and isn't expected to
 * send a picture, so only "all" (and "nostats") count for cameras unless a
 * picture was promised. Counters a browser doesn't report are skipped, never
 * taken as stalled. Becoming visible again restarts the decode clock.
 */

export interface FlowSample {
  /** getStats answered. When false the other fields are ignored. */
  ok: boolean
  /** Cumulative bytes received, per kind (absent: no such statistics). */
  video?: number
  audio?: number
  /** Cumulative decoded video frames (absent: not reported). */
  framesDecoded?: number
  /** The server agreed to send a picture on this connection. */
  expectVideo: boolean
  /** The page is hidden (background tab, minimised). */
  hidden: boolean
}

export type Stall = 'picture' | 'decode' | 'missing' | 'nostats' | 'all'

export interface FlowLimits {
  /** Judge the picture on its own (the program). */
  picture: boolean
  /** Picture bytes or decoding standing still this long. */
  pictureMs: number
  /** Everything standing still this long. */
  allMs: number
  /** No statistics at all this long. */
  noStatsMs: number
  /** After connecting, a promised picture may take this long to appear. */
  firstVideoMs: number
}

export const PROGRAM_FLOW: FlowLimits = { picture: true, pictureMs: 8_000, allMs: 8_000, noStatsMs: 15_000, firstVideoMs: 10_000 }
export const CAMERA_FLOW: FlowLimits = { picture: false, pictureMs: 12_000, allMs: 12_000, noStatsMs: 20_000, firstVideoMs: 15_000 }

type Key = 'video' | 'audio' | 'frames'

export interface FlowState {
  startedAt: number
  lastOkAt: number
  last: Partial<Record<Key, number>>
  movedAt: Partial<Record<Key, number>>
  wasHidden: boolean
}

export function startFlow(now: number): FlowState {
  return { startedAt: now, lastOkAt: now, last: {}, movedAt: {}, wasHidden: false }
}

export function flowStep(s: FlowState, sample: FlowSample, now: number, limits: FlowLimits): { state: FlowState; stalled: Stall | null } {
  if (!sample.ok) {
    const state = { ...s }
    return { state, stalled: now - s.lastOkAt >= limits.noStatsMs ? 'nostats' : null }
  }
  const values: Partial<Record<Key, number>> = { video: sample.video, audio: sample.audio, frames: sample.framesDecoded }
  const movedAt: Partial<Record<Key, number>> = {}
  const last: Partial<Record<Key, number>> = {}
  for (const k of ['video', 'audio', 'frames'] as Key[]) {
    const v = values[k]
    if (typeof v !== 'number' || !Number.isFinite(v)) continue
    last[k] = v
    const before = s.last[k]
    // New, moved, or went back (a new connection's counters): it moved.
    movedAt[k] = before === undefined || v !== before ? now : (s.movedAt[k] ?? now)
  }
  // Back from hidden: decoding may have been paused; start its clock again.
  if (s.wasHidden && !sample.hidden && movedAt.frames !== undefined) movedAt.frames = now
  const state: FlowState = { startedAt: s.startedAt, lastOkAt: now, last, movedAt, wasHidden: sample.hidden }
  const since = (k: Key) => (movedAt[k] === undefined ? null : now - movedAt[k]!)

  // A promised picture whose statistics never appeared.
  if (sample.expectVideo && last.video === undefined && now - s.startedAt >= limits.firstVideoMs) {
    return { state, stalled: 'missing' }
  }
  const v = since('video')
  if (limits.picture && v !== null && v >= limits.pictureMs) return { state, stalled: 'picture' }
  // Bytes arriving, frames not decoding (visible pages only).
  const f = since('frames')
  if (!sample.hidden && f !== null && v !== null && v < limits.pictureMs && f >= limits.pictureMs) {
    return { state, stalled: 'decode' }
  }
  const kinds = (['video', 'audio'] as Key[]).filter((k) => movedAt[k] !== undefined)
  if (kinds.length > 0 && kinds.every((k) => since(k)! >= limits.allMs)) return { state, stalled: 'all' }
  return { state, stalled: null }
}

/** What a stall means, for the player's message. */
export const STALL_REASON: Record<Stall, string> = {
  picture: 'The picture stopped arriving; reconnecting',
  decode: 'The picture is arriving but not playing; reconnecting',
  missing: 'The picture never started; reconnecting',
  nostats: 'The connection stopped reporting; reconnecting',
  all: 'Nothing was arriving; reconnecting',
}
