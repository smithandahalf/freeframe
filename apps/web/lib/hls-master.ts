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
