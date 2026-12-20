/**
 * Frozen-stream watchdog for the Live Room (fork).
 *
 * A connection can stay "connected" while nothing arrives any more: the
 * route died quietly, or MediaMTX's reader stalled. The player then shows
 * a still frame forever. Byte counters tell: for the program, a picture
 * that stops arriving while it should be playing; for anything, every
 * counter standing still. Each is judged against the last time that
 * counter moved, so a slow trickle is fine and only a real stop counts.
 *
 * A camera that's off (its picture taken out on purpose) still sends its
 * sound, so only "nothing at all" counts for cameras.
 */

export interface FlowSample {
  /** Cumulative bytes received, per kind (absent: no such track). */
  video?: number
  audio?: number
}

export interface FlowState {
  last: FlowSample
  /** When each counter last moved. */
  movedAt: { video?: number; audio?: number }
}

export interface FlowLimits {
  /** Judge the picture on its own (the program): stalled after this long. */
  pictureMs?: number
  /** Everything standing still this long. */
  allMs: number
}

export const PROGRAM_FLOW: FlowLimits = { pictureMs: 8_000, allMs: 8_000 }
export const CAMERA_FLOW: FlowLimits = { allMs: 12_000 }

export function startFlow(now: number): FlowState {
  return { last: {}, movedAt: { video: now, audio: now } }
}

export function flowStep(
  s: FlowState,
  sample: FlowSample,
  now: number,
  limits: FlowLimits,
): { state: FlowState; stalled: null | 'picture' | 'all' } {
  const movedAt = { ...s.movedAt }
  for (const k of ['video', 'audio'] as const) {
    const v = sample[k]
    if (v === undefined) {
      delete movedAt[k]
      continue
    }
    const before = s.last[k]
    // New, moved, or went back (a new connection's counters): it moved.
    if (before === undefined || v !== before) movedAt[k] = now
    else if (movedAt[k] === undefined) movedAt[k] = now
  }
  const state = { last: { ...sample }, movedAt }
  const kinds = (['video', 'audio'] as const).filter((k) => movedAt[k] !== undefined)
  if (kinds.length === 0) return { state, stalled: null }
  if (limits.pictureMs !== undefined && movedAt.video !== undefined && now - movedAt.video >= limits.pictureMs) {
    return { state, stalled: 'picture' }
  }
  if (kinds.every((k) => now - movedAt[k]! >= limits.allMs)) return { state, stalled: 'all' }
  return { state, stalled: null }
}
