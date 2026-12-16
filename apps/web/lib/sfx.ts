/**
 * The sound effects library (fork). See routers/sfx.py.
 */
import { API_URL } from '@/lib/auth-transport'

export interface SfxItem {
  id: string
  name: string
  ext: string
  rel_path: string
  library: string
  folder: string
  description: string
  category: string
  subcategory: string
  duration: number | null
  sample_rate: number | null
  channels: number | null
  bits: number | null
  size: number
  favorite: boolean
  keywords?: string
  /** "claude" when Claude wrote its description and keywords. */
  tagged_by?: string
  /** Signed, relative to the API. */
  audio: string
}

export interface SfxStatus {
  mounted: boolean
  count: number
  libraries: { name: string; key: string; count: number }[]
  categories: { name: string; count: number }[]
  scan: {
    state?: string; done?: number; total?: number; added?: number; changed?: number; removed?: number; error?: string | null
    finished_at?: number; listed?: number; unreadable?: number; unreadable_example?: string | null
  }
  can_scan: boolean
  /** Claude describing untagged sounds. */
  describe?: { state?: string; done?: number; total?: number; error?: string | null; everything?: boolean; started_at?: number }
  untagged?: number
  /** Not yet through Claude at all (fork): what "Describe everything" covers. */
  not_by_claude?: number
}

export interface SfxCollection {
  id: string
  name: string
  shared: boolean
  mine: boolean
  count: number
}

/** An absolute link to the API (a file dragged out of the browser needs one). */
export function apiHref(path: string): string {
  const base = API_URL.replace(/\/$/, '')
  const full = `${base}${path}`
  if (/^https?:\/\//i.test(full)) return full
  return typeof window === 'undefined' ? full : new URL(full, window.location.origin).toString()
}

/** The link to the file to keep: all of it, or from..to seconds. */
export function fileHref(item: SfxItem, region?: { start: number; end: number } | null): string {
  let href = `${item.audio}&dl=1`
  if (region && region.end > region.start) href += `&start=${region.start.toFixed(3)}&end=${region.end.toFixed(3)}`
  return apiHref(href)
}

export function fileName(item: SfxItem, region?: { start: number; end: number } | null): string {
  const clean = item.name.replace(/[^\w .-]+/g, '_')
  return region && region.end > region.start ? `${clean}_${region.start.toFixed(2)}-${region.end.toFixed(2)}.wav` : `${clean}.${item.ext}`
}

/** "0:04.2", "1:12" */
export function length(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return ''
  // Tenths under a minute (59.97 s shows as 1:00, not 0:60.0).
  const r = seconds < 59.95 ? Math.round(seconds * 10) / 10 : Math.floor(seconds)
  const m = Math.floor(r / 60)
  const s = r - m * 60
  return r < 60 ? `0:${s.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(s)).padStart(2, '0')}`
}

export function format(item: SfxItem): string {
  const bits = [item.sample_rate ? `${(item.sample_rate / 1000).toFixed(item.sample_rate % 1000 ? 1 : 0)} kHz` : '', item.bits ? `${item.bits}-bit` : '',
    item.channels ? (item.channels === 1 ? 'mono' : item.channels === 2 ? 'stereo' : `${item.channels} ch`) : '']
  return bits.filter(Boolean).join(' · ')
}

const MAC_KEY = 'ff-sfx-mac-root'

/** Where the library folder is mounted on this Mac, for "Copy path". */
export function macRoot(): string {
  try {
    return window.localStorage.getItem(MAC_KEY) ?? ''
  } catch {
    return ''
  }
}

export function setMacRoot(v: string) {
  try {
    window.localStorage.setItem(MAC_KEY, v)
  } catch {
    // private mode: asked again next time
  }
}
