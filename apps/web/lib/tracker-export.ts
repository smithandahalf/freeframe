/**
 * Tracker exports (fork): the VFX list, cue sheet or continuity as Excel
 * (a thumbnail per row) or a FileMaker package, made by the API.
 */
import { getAccessToken } from '@/lib/auth'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'
import { linkSession } from '@/lib/tracker-links'

export type ExportKind = 'vfx' | 'music' | 'continuity'
export type ExportFormat = 'xlsx' | 'filemaker'

export async function download(url: string, headers: Record<string, string>, fallback: string) {
  const res = await fetch(url, { headers })
  if (!res.ok) {
    let detail = `Export failed (${res.status})`
    try {
      const j = await res.json()
      if (typeof j.detail === 'string') detail = j.detail
    } catch {
      // keep the status
    }
    throw new Error(detail)
  }
  const blob = await res.blob()
  const disposition = res.headers.get('content-disposition') || ''
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition)
  const plain = /filename="([^"]+)"/.exec(disposition)
  const name = star ? decodeURIComponent(star[1]) : plain?.[1] || fallback
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = name
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    a.remove()
    URL.revokeObjectURL(href)
  }, 1000)
}

const query = (format: ExportFormat, thumbs: boolean) => `?format=${format}&thumbs=${thumbs ? 'true' : 'false'}`
const fallbackName = (format: ExportFormat) => (format === 'xlsx' ? 'export.xlsx' : 'export.zip')

export function exportAsset(assetId: string, kind: ExportKind, format: ExportFormat, thumbs: boolean) {
  return download(
    `${API_URL}/assets/${assetId}/export/${kind}${query(format, thumbs)}`,
    { Authorization: `Bearer ${getAccessToken()}` },
    fallbackName(format),
  )
}

export function exportLink(token: string, kind: ExportKind, format: ExportFormat, thumbs: boolean) {
  const session = linkSession(token)
  return download(
    `${API_URL}/tl/${encodeURIComponent(token)}/export/${kind}${query(format, thumbs)}`,
    session ? { 'X-Tracker-Session': session } : {},
    fallbackName(format),
  )
}

/** A file from the API with the signed-in user's token. */
export function downloadAuthed(path: string, fallback: string) {
  return download(`${API_URL}${path}`, { Authorization: `Bearer ${getAccessToken()}` }, fallback)
}
