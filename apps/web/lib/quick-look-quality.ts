/**
 * The quick looks' picture quality (fork). In Auto a quick look rarely got
 * past the lowest rungs: hls.js (Chrome) starts below the top and climbs
 * as segments are measured, and Safari's own HLS (the Mac app, since the
 * green-frame fix) climbs slower still, and a quick look is over in a few
 * seconds. So a quick look plays one rung, the best by default, picked here
 * and remembered on this browser. One rung for the whole play also keeps
 * Safari's engine from switching mid-play, which is what flashed green.
 */
import * as React from 'react'
import useSWR from 'swr'
import { monitorMaster } from './monitor-master'

export type QualityPref = 'auto' | 'best' | `${number}`

export interface Variant {
  height: number
  width: number
  bandwidth: number
  url: string
  /** Its line in the master (EXT-X-STREAM-INF). */
  info: string
}

const KEY = 'ff:quick-look-quality'

/**
 * The rungs a master playlist lists, best first, with absolute URLs.
 *
 * `base` is the master's own address, which on a server with its API at /api
 * is a path, not a full URL. `new URL(rung, '/api/...')` throws, so every rung
 * was dropped, the picker hid itself, and "Best" quietly played the master:
 * Auto. In Safari's engine Auto drops to a low rung on every replay.
 */
export function parseMaster(text: string, masterUrl: string): Variant[] {
  const base = typeof window === 'undefined' ? masterUrl : new URL(masterUrl, window.location.href).toString()
  const lines = text.split(/\r?\n/)
  const out: Variant[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue
    const uri = lines.slice(i + 1).find((l) => l.trim() && !l.startsWith('#'))
    if (!uri) continue
    const res = /RESOLUTION=(\d+)x(\d+)/.exec(line)
    const bw = /[:,]BANDWIDTH=(\d+)/.exec(line)
    let url: string
    try {
      url = new URL(uri.trim(), base).toString()
    } catch {
      continue
    }
    const w = res ? Number(res[1]) : 0
    const h = res ? Number(res[2]) : 0
    // Named by the short side, as the player names its rungs.
    out.push({ width: w, height: w && h ? Math.min(w, h) : h, bandwidth: bw ? Number(bw[1]) : 0, url, info: line.trim() })
  }
  return out.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth)
}

/** The rung a preference picks: Best is the top; a height is that rung or
 *  the nearest below it (the top when none is); Auto is none (the master). */
export function pickVariant(variants: Variant[], pref: QualityPref): Variant | null {
  if (pref === 'auto' || !variants.length) return null
  if (pref === 'best') return variants[0]
  const h = Number(pref)
  return variants.find((v) => v.height <= h) ?? variants[variants.length - 1]
}

function readPref(): QualityPref {
  try {
    const v = window.localStorage.getItem(KEY)
    if (v === 'auto' || v === 'best' || (v && /^\d+$/.test(v))) return v as QualityPref
  } catch {
    // Private window: the default.
  }
  return 'best'
}

/** The quality picked for quick looks, shared by every quick look on the page. */
const listeners = new Set<(p: QualityPref) => void>()

export function useQuickLookPref(): [QualityPref, (p: QualityPref) => void] {
  const [pref, setPref] = React.useState<QualityPref>(() => (typeof window === 'undefined' ? 'best' : readPref()))
  React.useEffect(() => {
    listeners.add(setPref)
    return () => {
      listeners.delete(setPref)
    }
  }, [])
  const change = React.useCallback((p: QualityPref) => {
    try {
      window.localStorage.setItem(KEY, p)
    } catch {
      // For this page only.
    }
    for (const l of listeners) l(p)
  }, [])
  return [pref, change]
}

/** A master with just that rung: Safari's own player can be told where to open in one (openingMaster in lib/hls-master). */
export function rungMaster(v: Variant): string {
  return ['#EXTM3U', v.info, v.url, ''].join('\n')
}

/** A quick look's source at the picked quality: the rung's own playlist, or
 *  the master in Auto (or while the master's being read, or when it isn't
 *  HLS). Its rungs too, for the picker. */
export function useQuickLookSource(master: string | null, pref: QualityPref): { src: string | null; variants: Variant[]; ready: boolean; opening?: string } {
  const hls = !!master && master.includes('.m3u8')
  const { data, error } = useSWR<Variant[]>(hls ? ['quick-look-master', master] : null, async () => {
    const warm = monitorMaster(master!)
    if (warm) return parseMaster(warm, master!)
    // A stalled quality lookup must not leave a playable video waiting forever.
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 4000)
    try {
      const res = await fetch(master!, { signal: controller.signal })
      if (!res.ok) throw new Error(String(res.status))
      return parseMaster(await res.text(), master!)
    } finally {
      clearTimeout(timeout)
    }
  }, { revalidateOnFocus: false, dedupingInterval: 30000, shouldRetryOnError: false })
  const variants = data ?? []
  // Wait for the rungs before playing (unless Auto), so the picture doesn't
  // start in Auto and reload a moment later.
  if (!hls || pref === 'auto' || (error && !data)) return { src: master, variants, ready: true }
  if (!data) return { src: null, variants, ready: false }
  const v = pickVariant(variants, pref)
  return { src: v?.url ?? master, variants, ready: true, opening: v ? rungMaster(v) : undefined }
}
