/**
 * Match music files to the cue sheet's music or the library's (fork): the
 * files the editor brought into Avid carry the names the AAF has, give or
 * take an extension, a subclip's timecode or some punctuation.
 */

/** A name as it matches another: the server's music_key, in the browser. */
export function musicKey(s: string): string {
  let t = (s || '').trim()
  t = t.replace(/,\s*audio mixdown.*$/i, '')
  t = t.replace(/(\.(copy|sub)\.\d+)+$/i, '')
  t = t.replace(/\.[A-Za-z0-9]{2,5}$/, '')
  t = t.replace(/\s\d{2}_\d{2}_\d{2}_\d{2}$/, '')
  t = t.toLowerCase().replace(/[\s_\-\u2013\u2014.,()[\]'\u2019"!?&:;/|]+/g, ' ')
  return t.split(' ').filter(Boolean).join(' ')
}

/** A title from a file's name: no extension, no leading track number. */
export function titleFromFile(name: string): string {
  return name
    .replace(/\.[A-Za-z0-9]{2,5}$/, '')
    .replace(/^\d{1,3}\s*[-.]\s*/, '')
    .trim()
}

const noTrack = (k: string) => k.replace(/^\d{1,3} /, '')

/** How well a file's name fits a piece of music's names: 0 (not at all) to 1. */
export function nameScore(file: string, names: string[]): number {
  const f = musicKey(file)
  if (!f) return 0
  let best = 0
  for (const n of names) {
    const k = musicKey(n)
    if (!k) continue
    if (k === f) return 1
    if (noTrack(k) === noTrack(f)) best = Math.max(best, 0.95)
    const [short, long] = k.length < f.length ? [k, f] : [f, k]
    if (short.length >= 8 && long.includes(short)) best = Math.max(best, 0.8)
    const a = new Set(f.split(' '))
    const b = new Set(k.split(' '))
    const shared = [...a].filter((w) => b.has(w)).length
    const ratio = shared / Math.max(a.size, b.size)
    if (shared >= 2 && ratio >= 0.75) best = Math.max(best, 0.5 + 0.3 * ratio)
  }
  return best
}

export interface MatchTarget {
  id: string
  names: string[]
}

export interface FileMatch {
  file: File
  target: string | null
  score: number
}

/** Each file to the music it fits best, each piece of music taken once. */
export function matchFiles(files: File[], targets: MatchTarget[]): FileMatch[] {
  const pairs: { i: number; t: string; s: number }[] = []
  files.forEach((f, i) => {
    for (const t of targets) {
      const s = nameScore(f.name, t.names)
      if (s >= 0.6) pairs.push({ i, t: t.id, s })
    }
  })
  pairs.sort((a, b) => b.s - a.s)
  const out: FileMatch[] = files.map((file) => ({ file, target: null, score: 0 }))
  const taken = new Set<string>()
  for (const p of pairs) {
    if (out[p.i].target || taken.has(p.t)) continue
    out[p.i] = { ...out[p.i], target: p.t, score: p.s }
    taken.add(p.t)
  }
  return out
}

/** Put a file where a presigned URL says, with progress (0–1). */
export function putFile(url: string, file: File, onProgress?: (p: number) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('PUT', url)
    x.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
    x.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total)
    }
    x.onload = () => (x.status < 300 ? resolve() : reject(new Error(String(x.status))))
    x.onerror = () => reject(new Error('network'))
    x.send(file)
  })
}

/** Many music files at once (fork): one row per file, where it goes and why. */
export const BULK_NEW = '__new__'
export const BULK_SKIP = ''

export interface BulkRow {
  file: File
  /** The folders it was in, from the dropped folder down. */
  dirs: string[]
  /** A target's id, BULK_NEW (new music) or BULK_SKIP. */
  target: string
  score: number
  /** Chosen by hand (a match, a skip or new music): never re-matched. */
  manual?: boolean
  progress?: number
  done?: boolean
  /** The slot it was uploaded as, once done. */
  doneAs?: 'temp' | 'master'
  error?: string
}

const sameFile = (a: BulkRow, f: File, dirs: string[]) =>
  a.file === f ||
  (a.file.name === f.name && a.file.size === f.size && a.file.lastModified === f.lastModified && a.dirs.join('/') === dirs.join('/'))

/** Rows with more files added: the rows already here keep their choices
 *  (by hand or not, uploaded or not); the new files are matched to the music
 *  no row has yet. Listed folder by folder, as on disk. */
export function addBulkRows(
  rows: BulkRow[],
  picked: { file: File; dirs: string[] }[],
  targets: MatchTarget[],
  allowNew: boolean,
): BulkRow[] {
  const fresh = picked.filter(({ file, dirs }) => !rows.some((r) => sameFile(r, file, dirs)))
  const taken = new Set(rows.filter((r) => r.target !== BULK_SKIP && r.target !== BULK_NEW).map((r) => r.target))
  const m = matchFiles(
    fresh.map((x) => x.file),
    targets.filter((t) => !taken.has(t.id)),
  )
  const added: BulkRow[] = m.map((x, i) => ({
    file: x.file,
    dirs: fresh[i].dirs,
    target: x.target ?? (allowNew ? BULK_NEW : BULK_SKIP),
    score: x.score,
  }))
  const path = (r: BulkRow) => [...r.dirs, r.file.name].join('/')
  return [...rows, ...added].sort((a, b) => a.dirs.join('/').localeCompare(b.dirs.join('/')) || path(a).localeCompare(path(b)))
}

/** Music that more than one row would put a file in, as `slot`: target id
 *  → the rows' indexes. Rows that failed don't count; ones already uploaded
 *  as this slot do (another would replace them). */
export function bulkConflicts(rows: BulkRow[], slot: 'temp' | 'master' = 'temp'): Map<string, number[]> {
  const by = new Map<string, number[]>()
  rows.forEach((r, i) => {
    if (r.target === BULK_SKIP || r.target === BULK_NEW || r.error) return
    if (r.done && r.doneAs && r.doneAs !== slot) return
    by.set(r.target, [...(by.get(r.target) ?? []), i])
  })
  return new Map([...by].filter(([, xs]) => xs.length > 1))
}
