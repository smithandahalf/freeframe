import { frameToSeconds, type CutSide, type SourceBase } from './record-clock'

type Span = { start: number; end: number }
export type Shot = { a: number; b: number; clip: string }
export type SheetEvidence = {
  version_id: string | null
  rows: (Span & { number: string; by?: { number?: string; location?:string; description?:string; int_ext?:string; dn?:string }
    location?:string; description?:string; int_ext?:string; dn?:string })[]
  shots?: Shot[]
  shots_from?: string | null
  script_scenes?: { number?: string }[] | null
  duration?: number | null
}
export type Picture = CutSide & {
  cut_src?: ([number,number|null]|null)[]; version_id?: string; cut_clips?: string[]; frame_offset?: number | null
}
export type Identity = {
  number: string
  source: 'Continuity' | 'AAF'
  confidence: 'confirmed' | 'strong' | 'review' | 'conflict'
  detail: string
  clips: string[]
}

function normalize(value: string) {
  return value.toUpperCase().replace(/^0+(?=\d)/, '')
}

// Never interpret a bare counter, reel, camera roll, date or timecode as a slate.
export function slate(name: string) {
  const text = name.trim()
  const marked = /(?:^|[ _.-])S(?:C|CN|CENE)?[ ._-]?([A-Z]?\d{1,4}[A-Z]{0,3})[ ._-]?T(?:K|AKE)?[ ._-]?\d{1,3}(?=$|[ ._-])/i.exec(text)
    ?? /(?:^|[ _.-])SC(?:ENE)?[ ._-]?([A-Z]?\d{1,4}[A-Z]{0,3})(?=$|[ ._-])/i.exec(text)
  if (marked) return normalize(marked[1])
  if (/^\d{4}[-_.]\d{1,2}[-_.]\d{1,2}/.test(text)) return null
  const simple = /^(\d{1,3}[A-Z]{0,3})[ _/.\-](?:T(?:K|AKE)?[ ._-]?)?\d{1,3}(?=$|[ ._-])/i.exec(text)
    ?? /^(\d{1,3}[A-Z]{1,3})\d{1,3}$/i.exec(text)
  return simple ? normalize(simple[1]) : null
}

// The sheet can be empty before "Propose rows". Use the same version-bound
// picture edit list and record clock as the other workspace trackers.
export function pictureShots(version: string, picture?: Picture | null, base?: SourceBase | null, sheet?: SheetEvidence) {
  if (!version || picture?.version_id !== version) return []
  const frames = picture.cut_points ?? []
  const clips = picture.cut_clips ?? []
  const duration = base?.duration ?? (sheet?.version_id === version ? sheet.duration : null)
  const shots: Shot[] = []
  const seconds = (frame: number) => frameToSeconds(frame + (picture.frame_offset ?? 0), picture, base)
  for (let i = 0; i < frames.length; i++) {
    const a = seconds(frames[i])
    // The production API caps the picture list at 2,000 entries. Do not
    // extrapolate the final visible clip across the rest of a truncated cut.
    const b = i + 1 < frames.length ? seconds(frames[i + 1]) : frames.length < 2000 ? duration : null
    if (b != null && b > a && clips[i]) shots.push({ a, b, clip: clips[i] })
  }
  if (!shots.length && sheet?.version_id === version && sheet.shots_from === 'aaf') return sheet.shots ?? []
  return shots
}

function overlap(a: Span, b: Span) {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start))
}

// Build once per cut. Merge overlapping speech intervals so simultaneous
// speakers never double count a frame. A dialogue cutaway cannot win by votes.
export function sceneResolver(shots: Shot[], lines: Span[], sheet?: SheetEvidence) {
  const known = new Set((sheet?.script_scenes ?? []).map(sc => normalize(sc.number ?? '')))
  const confirmed = (sheet?.rows ?? []).filter(row => row.by?.number === 'you')
  const speech: Span[] = []
  for (const line of [...lines].sort((a,b) => a.start - b.start)) {
    if (!(line.end > line.start)) continue
    const last = speech[speech.length - 1]
    if (last && last.end >= line.start) last.end = Math.max(last.end, line.end)
    else speech.push({ start: line.start, end: line.end })
  }
  const named = shots.flatMap(({ a, b, clip }) => {
    const raw = slate(clip)
    if (!raw || !(b > a)) return []
    const base = raw.replace(/[A-Z]+$/, '')
    const number = !known.has(raw) && known.has(base) ? base : raw
    return [{ start: a, end: b, clip, number, setup: raw !== base && !known.has(raw) }]
  }).sort((a,b) => a.start - b.start)

  return (range: Span): Identity | null => {
    const duration = range.end - range.start
    if (!(duration > 0)) return null
    const manual = confirmed.filter(row => overlap(row, range) >= duration * 0.7)
    if (manual.length === 1) {
      const number = manual[0].number.trim()
      return number ? { number, source: 'Continuity', confidence: 'confirmed', detail: 'Number saved by an editor in Continuity.', clips: [] } : null
    }
    if (manual.length > 1) return null
    const dialogue = speech.filter(line => overlap(range, line) > 0)
    const spoken = dialogue.reduce((sum, line) => sum + overlap(range, line), 0)
    const groups = new Map<string, { time: number; voice: number; clips: Set<string>; setup: boolean }>()
    for (const shot of named) {
      if (shot.start >= range.end) break
      if (shot.end <= range.start) continue
      const group = groups.get(shot.number) ?? { time: 0, voice: 0, clips: new Set<string>(), setup: false }
      group.time += overlap(range, shot)
      const part = { start: Math.max(shot.start, range.start), end: Math.min(shot.end, range.end) }
      for (const line of dialogue) group.voice += overlap(part, line)
      group.clips.add(shot.clip)
      group.setup ||= shot.setup
      groups.set(shot.number, group)
    }
    const ranked = [...groups].sort((a,b) => b[1].time - a[1].time)
    if (!ranked.length) return null
    const [number, best] = ranked[0]
    const coverage = best.time / duration
    const voice = spoken ? best.voice / spoken : 0
    const clips = [...best.clips]
    const percent = (v: number) => Math.round(v * 100) + '%'
    const detail = percent(coverage) + ' of picture · ' + (spoken ? percent(voice) + ' of dialogue time' : 'no timed dialogue')
    if (coverage < 0.6 || (spoken > 0 && voice < 0.5)) {
      if (ranked.length < 2) return null
      return { number: '', source: 'AAF', confidence: 'conflict',
        detail: 'Mixed evidence · ' + ranked.slice(0, 3).map(([n,g]) => n + ' (' + percent(g.time / duration) + ')').join(', '),
        clips: ranked.slice(0, 3).map(([,g]) => [...g.clips][0]) }
    }
    const strong = coverage >= 0.8 && voice >= 0.7 && clips.length >= 2 && !best.setup
    return { number, source: 'AAF', confidence: strong ? 'strong' : 'review', clips,
      detail: detail + (best.setup ? ' · letter may identify a camera setup' : '') }
  }
}
