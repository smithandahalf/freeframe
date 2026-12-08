import { getAccessToken } from './auth'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'

export interface TranscriptSegment {
  start: number
  end: number
  text: string
}

export interface Transcript {
  enabled: boolean
  status: 'none' | 'queued' | 'ready' | 'failed'
  segments: TranscriptSegment[]
  language: string | null
  model: string | null
  error: string | null
  updated_at: string | null
}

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

export async function downloadCaptions(assetId: string, versionId: string, format: 'srt' | 'vtt'): Promise<void> {
  const res = await fetch(`${API_URL}/assets/${assetId}/versions/${versionId}/captions?format=${format}`, {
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
