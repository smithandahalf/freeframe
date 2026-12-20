/**
 * Live Room playback statistics helpers (fork).
 */

/** A track's jitter-buffer counters (inbound-rtp jitterBufferDelay, in
 *  seconds summed over emitted samples, and jitterBufferEmittedCount). */
export interface BufferCounters {
  delay: number
  count: number
}

export function bufferCounters(s: Record<string, unknown> | null | undefined): BufferCounters | null {
  if (!s) return null
  const delay = s.jitterBufferDelay
  const count = s.jitterBufferEmittedCount
  if (typeof delay !== 'number' || typeof count !== 'number' || !Number.isFinite(delay) || !Number.isFinite(count)) return null
  return { delay, count }
}

/**
 * How much a track is buffered over the last interval, in ms: the change in
 * total delay over the change in samples emitted, so it shows now, not the
 * average since connecting. The first reading (nothing to compare with), a
 * counter that went back (a new connection's), or no samples emitted in the
 * interval: the lifetime average of the current counters, or null when
 * there's none.
 */
export function intervalBufferMs(cur: BufferCounters | null, prev: BufferCounters | null): number | null {
  if (!cur) return null
  const lifetime = cur.count > 0 ? (cur.delay / cur.count) * 1000 : null
  if (!prev) return lifetime
  const dCount = cur.count - prev.count
  const dDelay = cur.delay - prev.delay
  if (dCount < 0 || dDelay < 0) return lifetime
  if (dCount === 0) return null
  return (dDelay / dCount) * 1000
}
