import { getAccessToken } from './auth'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'

export interface TranscriptSegment {
  scene?: string | number
  start: number
  end: number
  text: string
  /** Character matched from a script, or set by hand. */
  speaker?: string
  /** 0..1; 1 when set by hand. */
  speaker_confidence?: number
  /** Includes deliberate manual clearing of the speaker. */
  speaker_manual?: boolean
  /** The words were corrected by hand. */
  edited?: boolean
}

export interface Transcript {
  speaker_review_guard?: boolean
  enabled: boolean
  /** The server's language for automatic transcriptions, or 'auto'. */
  default_language?: string
  status: 'none' | 'queued' | 'ready' | 'failed'
  segments: TranscriptSegment[]
  language: string | null
  model: string | null
  error: string | null
  /** 0..1 while lines are arriving window by window; null otherwise. */
  progress?: number | null
  /** The script document speakers were matched against. */
  script_asset_id?: string | null
  /** Every script matched against (fork). */
  script_asset_ids?: string[]
  speakers?: string[]
  /** Speakers taken off the list (fork). */
  excluded_speakers?: string[]
  /** What carried over from the last transcript of this cut (fork). */
  carried?: { speakers: number; words: number; removed: number } | null
  /** Some line was corrected by hand; transcribing again would lose that. */
  edited?: boolean
  updated_at: string | null
}

/** A steady colour per speaker name, from a small palette that reads on dark. */
const SPEAKER_COLORS = ['#7aa2f7', '#e0af68', '#9ece6a', '#f7768e', '#bb9af7', '#7dcfff', '#ff9e64', '#73daca']
export function speakerColor(name: string): string {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0
  return SPEAKER_COLORS[h % SPEAKER_COLORS.length]
}

/** Whisper language codes offered in the picker. English first: most work is in English. */
export const TRANSCRIPT_LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'auto', label: 'Detect automatically' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'it', label: 'Italian' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'nl', label: 'Dutch' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ar', label: 'Arabic' },
  { code: 'ru', label: 'Russian' },
]

export function transcriptKey(assetId: string, versionId: string): string {
  return `/assets/${assetId}/versions/${versionId}/transcript`
}

/** The segment playing at `time`, by binary search over sorted segments. */
export function segmentAt(segments: TranscriptSegment[], time: number): number {
  let lo = 0
  let hi = segments.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const s = segments[mid]
    if (time < s.start) hi = mid - 1
    else if (time >= s.end) lo = mid + 1
    else return mid
  }
  return -1
}

export async function downloadCaptions(
  assetId: string, versionId: string, format: 'srt' | 'vtt', withSpeakers = false,
): Promise<void> {
  const sp = withSpeakers ? '&speakers=true' : ''
  const res = await fetch(`${API_URL}/assets/${assetId}/versions/${versionId}/captions?format=${format}${sp}`, {
    headers: { Authorization: `Bearer ${getAccessToken()}` },
  })
  if (!res.ok) throw new Error(`Export failed (${res.status})`)
  const blob = await res.blob()
  const disposition = res.headers.get('content-disposition') || ''
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition)
  const plain = /filename="([^"]+)"/.exec(disposition)
  const name = star ? decodeURIComponent(star[1]) : plain?.[1] || `captions.${format}`
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    a.remove()
    URL.revokeObjectURL(url)
  }, 1000)
}
