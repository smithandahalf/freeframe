/**
 * Universal playhead (fork): where you are in a film, kept as you move
 * between the editorial tools.
 *
 * The position is the frame of the media being played, keyed by its asset
 * and version: every tool shows the same video for a given asset and
 * version, so restoring needs no AAF arithmetic and can't drift. A frame is
 * an index at the writer's frame rate, kept with that rate as an exact
 * fraction (24000/1001, never 23.976); its time is the frame's middle,
 * (frame + ½) × den / num, so a frame boundary never rounds the wrong way. AAF record frames (which shot or cue is active) are worked out
 * per tool from this time, through frameToSeconds and the cut's sync.
 *
 * Kept in memory for the hand-off between pages and in sessionStorage, so
 * it survives a refresh while each browser tab keeps its own. Nothing goes
 * to the server, and nothing is written on every frame.
 */

import * as React from 'react'

export interface Playhead {
  frame: number
  /** The frame rate as an exact fraction: 24000/1001 for 23.976. */
  num: number
  den: number
  at: number
}

/** Where positions are kept between pages (fork). This tab's session
 *  storage now; a store that outlives the app (Remember Last Position) can
 *  be swapped in with setPlayheadBackend, nothing else changing. */
export interface PlayheadBackend {
  load(key: string): string | null
  save(key: string, value: string): void
}

const PREFIX = 'ff:playhead:'
export const sessionBackend: PlayheadBackend = {
  load: (key) => window.sessionStorage.getItem(PREFIX + key),
  save: (key, value) => window.sessionStorage.setItem(PREFIX + key, value),
}
let backend: PlayheadBackend = sessionBackend
export function setPlayheadBackend(b: PlayheadBackend): void {
  backend = b
}

const memory = new Map<string, Playhead>()
const listeners = new Map<string, Set<(p: Playhead) => void>>()

export function playheadKey(assetId: string | null | undefined, versionId: string | null | undefined): string | null {
  return assetId && versionId ? `${assetId}:${versionId}` : null
}

/** A frame rate as an exact fraction: the NTSC rates (23.976, 29.97,
 *  47.952, 59.94, 119.88) as n×1000/1001, whole rates over 1, anything else
 *  to the thousandth. */
export function rationalFps(fps: number): { num: number; den: number } {
  for (const base of [24, 30, 48, 60, 120]) {
    if (Math.abs(fps - (base * 1000) / 1001) < 0.005) return { num: base * 1000, den: 1001 }
  }
  if (Math.abs(fps - Math.round(fps)) < 0.001) return { num: Math.round(fps), den: 1 }
  return { num: Math.round(fps * 1000), den: 1000 }
}

/** The frame a time is in (a hair under a boundary counts as it). */
export function frameAt(seconds: number, fps: number): number {
  const { num, den } = rationalFps(fps)
  return Math.max(0, Math.floor((seconds * num) / den + 1e-6))
}

/** The middle of a frame, in seconds: where to seek to show it. */
export function frameMiddle(frame: number, fps: number): number {
  const { num, den } = rationalFps(fps)
  return ((frame + 0.5) * den) / num
}

export function readPlayhead(key: string | null): Playhead | null {
  if (!key) return null
  const m = memory.get(key)
  if (m) return m
  try {
    const raw = backend.load(key)
    if (!raw) return null
    const p = JSON.parse(raw) as Partial<Playhead>
    if (typeof p.frame !== 'number' || p.frame < 0 || !(Number(p.num) > 0) || !(Number(p.den) > 0)) return null
    const ok = { frame: Math.floor(p.frame), num: Number(p.num), den: Number(p.den), at: p.at ?? 0 }
    memory.set(key, ok)
    return ok
  } catch {
    return null
  }
}

/** The remembered time, in seconds (the middle of its frame), or null. */
export function rememberedSeconds(key: string | null): number | null {
  const p = readPlayhead(key)
  return p ? ((p.frame + 0.5) * p.den) / p.num : null
}

/** Remember a time. `persist` false keeps it in memory only (during play);
 *  flushPlayhead writes it through. Listeners hear only a frame change. */
export function writePlayhead(key: string | null, seconds: number, fps: number, persist = true): void {
  if (!key || !Number.isFinite(seconds) || !(fps > 0)) return
  const { num, den } = rationalFps(fps)
  const frame = frameAt(seconds, fps)
  const prev = memory.get(key)
  const next = { frame, num, den, at: Date.now() }
  memory.set(key, next)
  if (persist) flushPlayhead(key)
  if (!prev || prev.frame !== frame || prev.num !== num || prev.den !== den) listeners.get(key)?.forEach((l) => l(next))
}

export function flushPlayhead(key: string | null): void {
  if (!key) return
  const p = memory.get(key)
  if (!p) return
  try {
    backend.save(key, JSON.stringify(p))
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
  backend = sessionBackend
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

/** The remembered time for a film, kept current as it changes in this tab,
 *  for a page with no player of its own (the trackers). Re-renders only
 *  when the frame changes. */
export function useRememberedSeconds(key: string | null): number | null {
  const subscribe = React.useCallback((fn: () => void) => subscribePlayhead(key, () => fn()), [key])
  return React.useSyncExternalStore(subscribe, () => rememberedSeconds(key), () => null)
}

// ─── Follow playhead (fork) ───────────────────────────────────────────────
// Lists that follow the playhead scroll to its row when it's out of view.
// On unless turned off; remembered on this browser, shared by every list.

const FOLLOW_KEY = 'ff:follow-playhead'
const followListeners = new Set<() => void>()

export function followingPlayhead(): boolean {
  try {
    return window.localStorage.getItem(FOLLOW_KEY) !== '0'
  } catch {
    return true
  }
}

export function setFollowingPlayhead(on: boolean): void {
  try {
    window.localStorage.setItem(FOLLOW_KEY, on ? '1' : '0')
  } catch {
    // For this page only: nothing to keep it in.
  }
  followListeners.forEach((l) => l())
}

export function useFollowPlayhead(): [boolean, (on: boolean) => void] {
  const subscribe = React.useCallback((fn: () => void) => {
    followListeners.add(fn)
    return () => {
      followListeners.delete(fn)
    }
  }, [])
  const on = React.useSyncExternalStore(subscribe, followingPlayhead, () => true)
  return [on, setFollowingPlayhead]
}
