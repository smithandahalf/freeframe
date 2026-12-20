/**
 * Universal playhead (fork): where you are in a film, kept as you move
 * between the editorial tools.
 *
 * The position is the frame of the media being played, keyed by its asset
 * and version: every tool shows the same video for a given asset and
 * version, so restoring needs no AAF arithmetic and can't drift. A frame is
 * an index at the writer's frame rate, kept with that rate; its time is the
 * frame's middle, (frame + ½) / fps, so a frame boundary never rounds the
 * wrong way. AAF record frames (which shot or cue is active) are worked out
 * per tool from this time, through frameToSeconds and the cut's sync.
 *
 * Kept in memory for the hand-off between pages and in sessionStorage, so
 * it survives a refresh while each browser tab keeps its own. Nothing goes
 * to the server, and nothing is written on every frame.
 */

export interface Playhead {
  frame: number
  fps: number
  at: number
}

const PREFIX = 'ff:playhead:'
const memory = new Map<string, Playhead>()
const listeners = new Map<string, Set<(p: Playhead) => void>>()

export function playheadKey(assetId: string | null | undefined, versionId: string | null | undefined): string | null {
  return assetId && versionId ? `${assetId}:${versionId}` : null
}

/** The frame a time is in, at fps (a hair under a boundary counts as it). */
export function frameAt(seconds: number, fps: number): number {
  return Math.max(0, Math.floor(seconds * fps + 1e-6))
}

/** The middle of a frame, in seconds. */
export function frameMiddle(frame: number, fps: number): number {
  return (frame + 0.5) / fps
}

export function readPlayhead(key: string | null): Playhead | null {
  if (!key) return null
  const m = memory.get(key)
  if (m) return m
  try {
    const raw = window.sessionStorage.getItem(PREFIX + key)
    if (!raw) return null
    const p = JSON.parse(raw) as Partial<Playhead>
    if (typeof p.frame !== 'number' || typeof p.fps !== 'number' || !(p.fps > 0) || p.frame < 0) return null
    const ok = { frame: Math.floor(p.frame), fps: p.fps, at: p.at ?? 0 }
    memory.set(key, ok)
    return ok
  } catch {
    return null
  }
}

/** The remembered time, in seconds, or null. */
export function rememberedSeconds(key: string | null): number | null {
  const p = readPlayhead(key)
  return p ? frameMiddle(p.frame, p.fps) : null
}

/** Remember a time. `persist` false keeps it in memory only (during play);
 *  flushPlayhead writes it through. Listeners hear only a frame change. */
export function writePlayhead(key: string | null, seconds: number, fps: number, persist = true): void {
  if (!key || !Number.isFinite(seconds) || !(fps > 0)) return
  const frame = frameAt(seconds, fps)
  const prev = memory.get(key)
  const next = { frame, fps, at: Date.now() }
  memory.set(key, next)
  if (persist) flushPlayhead(key)
  if (!prev || prev.frame !== frame || prev.fps !== fps) listeners.get(key)?.forEach((l) => l(next))
}

export function flushPlayhead(key: string | null): void {
  if (!key) return
  const p = memory.get(key)
  if (!p) return
  try {
    window.sessionStorage.setItem(PREFIX + key, JSON.stringify(p))
  } catch {
    // Storage full or blocked: kept for this page only.
  }
}

/** Hear the remembered frame change (same tab). */
export function subscribePlayhead(key: string | null, fn: (p: Playhead) => void): () => void {
  if (!key) return () => {}
  const set = listeners.get(key) ?? new Set()
  set.add(fn)
  listeners.set(key, set)
  return () => {
    set.delete(fn)
  }
}

/** For tests. */
export function _resetPlayheads(): void {
  memory.clear()
  listeners.clear()
}

/** The rows whose record range holds a record frame (in inclusive, out
 *  exclusive), in list order: every overlapping one. */
export function activeRows(rows: { in: number; out: number }[], frame: number): number[] {
  const out: number[] = []
  rows.forEach((r, i) => {
    if (r.in <= frame && frame < r.out) out.push(i)
  })
  return out
}
