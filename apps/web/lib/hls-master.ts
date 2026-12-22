/**
 * The renditions in an HLS master playlist (fork): what Safari's own HLS
 * player needs for a quality menu. Safari plays the master playlist (Auto)
 * itself and exposes no rendition list, so the menu comes from the master,
 * and a manual choice plays that rendition's own playlist. Our ladder muxes
 * audio into every rendition (`-var_stream_map v:i,a:i`), so a rendition's
 * playlist plays on its own, sound included.
 */

export interface MasterVariant {
  /** Absolute URL of the rendition's playlist (relative ones resolved against the master's). */
  url: string
  bandwidth: number
  width: number
  height: number
}

function attr(line: string, name: string): string | null {
  // Attribute lists: NAME=value or NAME="quoted, value", comma-separated.
  const re = new RegExp(`(?:^|,)${name}=("([^"]*)"|[^,]*)`)
  const m = line.slice(line.indexOf(':') + 1).match(re)
  if (!m) return null
  return m[2] ?? m[1]
}

/** The renditions of a master playlist; [] for a media playlist or anything unreadable. */
export function parseMaster(text: string, masterUrl: string): MasterVariant[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim())
  if (lines[0] !== '#EXTM3U') return []
  const out: MasterVariant[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue
    // The URI is the next line that is not a tag or blank.
    let j = i + 1
    while (j < lines.length && (lines[j] === '' || lines[j].startsWith('#'))) j++
    if (j >= lines.length) break
    let url: string
    try {
      url = new URL(lines[j], masterUrl).toString()
    } catch {
      continue
    }
    const bandwidth = Number(attr(line, 'BANDWIDTH') ?? 0) || 0
    const res = attr(line, 'RESOLUTION')
    const [w, h] = res && /^\d+x\d+$/.test(res) ? res.split('x').map(Number) : [0, 0]
    out.push({ url, bandwidth, width: w, height: h })
    i = j
  }
  return out
}

/** How a rendition is named: by its short side, as the ladder sizes a rung (a portrait 1080x1920 is 1080p). */
export function qualityLabel(width: number, height: number, bitrate: number): string {
  return height ? `${Math.min(width || height, height)}p` : `${Math.round(bitrate / 1000)}kbps`
}

/**
 * Which rendition Safari is showing in Auto, from the decoded picture's size,
 * or -1 where that can't be told for certain: no picture yet, or no rendition,
 * or more than one, of that size.
 */
export function variantForPicture(variants: readonly MasterVariant[], width: number, height: number): number {
  if (!width || !height) return -1
  const hits = variants.flatMap((v, i) => (v.width === width && v.height === height ? [i] : []))
  return hits.length === 1 ? hits[0] : -1
}

/**
 * The same master playlist, told where to open (fork, #389). Safari's own
 * player otherwise opens a film at its start and has to be moved: it loads
 * the first seconds, then throws them away for the place wanted. With
 * EXT-X-START (RFC 8216, 4.3.5.2) it goes straight there. And it begins with
 * the rendition listed first, so the one it was last showing is put first:
 * Auto still moves up or down from it.
 *
 * It's a data: URL, made in the page, so nothing changes on the server; every
 * address in it is absolute. Null where the playlist can't be rewritten for
 * certain (the caller then plays the original).
 */
export function openingMaster(text: string, masterUrl: string, startAt: number | null, firstHeight: number | null): string | null {
  const variants = parseMaster(text, masterUrl)
  if (!variants.length) return null
  const lines = text.split(/\r?\n/).map((l) => l.trim())
  // Separate audio or subtitle playlists, or a start of its own: left alone.
  if (lines.some((l) => /^#EXT-X-(MEDIA|I-FRAME-STREAM-INF|SESSION-|START|KEY|DEFINE)/.test(l))) return null
  const head: string[] = []
  const entries: { info: string; url: string; height: number }[] = []
  for (const l of lines) {
    if (l.startsWith('#EXT-X-STREAM-INF:')) entries.push({ info: l, url: '', height: 0 })
    else if (l.startsWith('#') && !entries.length && l !== '#EXTM3U') head.push(l)
  }
  if (entries.length !== variants.length) return null
  variants.forEach((v, i) => {
    entries[i].url = v.url
    entries[i].height = v.height
  })
  const at = firstHeight === null ? -1 : entries.findIndex((e) => e.height === firstHeight)
  if (at > 0) entries.unshift(...entries.splice(at, 1))
  const start = startAt !== null && startAt > 0 ? [`#EXT-X-START:TIME-OFFSET=${startAt.toFixed(6)},PRECISE=YES`] : []
  return ['#EXTM3U', ...head, ...start, ...entries.flatMap((e) => [e.info, e.url]), ''].join('\n')
}

export function playlistDataUrl(playlist: string): string {
  return `data:application/vnd.apple.mpegurl;base64,${btoa(playlist)}`
}

const HEIGHT_KEY = 'ff-native-height'

/** The rendition Safari's Auto was last showing, by height, so the next film opens on it. */
export function lastNativeHeight(): number | null {
  try {
    const n = Number(window.localStorage.getItem(HEIGHT_KEY))
    return n > 0 ? n : null
  } catch {
    return null
  }
}

export function noteNativeHeight(height: number): void {
  try {
    if (height > 0) window.localStorage.setItem(HEIGHT_KEY, String(height))
  } catch {
    // Storage blocked: Safari picks its own first rendition.
  }
}
