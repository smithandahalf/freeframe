/**
 * The picture change list (fork): what's seen in one cut against another,
 * event by event. See services/cut_diff.py.
 */
import { timecode } from '@/lib/cue-sheet'
import type { CutInfo } from '@/lib/edit-history'

export interface DiffEvent {
  rec_in: number
  rec_out: number
  clip: string
  tape: string
  file: string
  src_in: number | null
  src_out: number | null
  src_fps: number
  track: string
  speed: number
  effects: string[]
  /** Lets a lower layer show through (a key, PIP, opacity…). */
  layered: boolean
}

export type DiffKind = 'added' | 'removed' | 'replaced' | 'trimmed' | 'moved'

export interface DiffChange {
  kind: DiffKind
  new: DiffEvent | null
  old: DiffEvent | null
  head: number
  tail: number
  length: number
  shift: number
  at: number
  /** Added between two pieces of this clip (a cutaway over it). */
  over?: string | null
  /** A see-through layer (a title, keyed graphic, PIP), compared on its own. */
  overlay?: boolean
  pieces?: number
  vfx: string[]
  music: string[]
}

export interface CutDiff {
  from: CutInfo & { fps: number; start_frame: number; frame_offset?: number }
  to: CutInfo & { fps: number; start_frame: number; frame_offset?: number }
  missing: ('from' | 'to')[]
  changes: DiffChange[]
  counts: Partial<Record<DiffKind | 'unchanged' | 'overlay', number>>
  events: { old: number; new: number }
  /** Each cut's span and picture cuts, record frames (fork): the change map. */
  map?: {
    old: { span: number[]; cuts: number[]; shots?: [number, string, number | null, number | null][] }
    new: { span: number[]; cuts: number[]; shots?: [number, string, number | null, number | null][] }
  }
  /** [new in, new out, old frame at new in] per matched event (fork): where
   *  the same picture is in each cut, to gang the players. */
  sync?: [number, number, number][]
  /** [new in, new out, old in, old out, what] (fork): the stretches of each
   *  cut that go together, and whether they're the same picture (lib/twin-links). */
  links?: [number, number, number, number, number][]
}

export const DIFF_KIND: Record<DiffKind, { label: string; className: string }> = {
  added: { label: 'Added', className: 'bg-emerald-500/15 text-emerald-300' },
  removed: { label: 'Removed', className: 'bg-red-500/15 text-red-300' },
  replaced: { label: 'Replaced', className: 'bg-violet-500/15 text-violet-300' },
  trimmed: { label: 'Trimmed', className: 'bg-amber-500/15 text-amber-300' },
  moved: { label: 'Moved', className: 'bg-sky-500/15 text-sky-300' },
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n))

/** "Head +4 · tail −12" (frames added or taken off at each end). */
export function trimText(c: DiffChange): string {
  const parts: string[] = []
  if (c.head) parts.push(`head ${signed(c.head)}`)
  if (c.tail) parts.push(`tail ${signed(c.tail)}`)
  if (!parts.length && c.length) parts.push(`${signed(c.length)} fr`)
  return parts.join(' · ')
}

export function eventName(e: DiffEvent | null): string {
  if (!e) return ''
  return e.clip || e.tape || e.file || '(no name)'
}

export function srcText(e: DiffEvent | null): string {
  if (!e || e.src_in === null) return ''
  return timecode(e.src_in, e.src_fps || 24)
}

/** The list as CSV: one row per change, both cuts' timecodes. */
export function diffCsv(d: CutDiff): string {
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const rows = [['#', 'Change', 'New in', 'New out', 'Clip', 'Source in', 'Was', 'Old in', 'Old out', 'Head', 'Tail', 'Length', 'Shift', 'VFX shots', 'Music cues', 'Note']]
  d.changes.forEach((c, i) => {
    rows.push([
      String(i + 1), DIFF_KIND[c.kind].label,
      c.new ? timecode(c.new.rec_in, d.to.fps) : '', c.new ? timecode(c.new.rec_out, d.to.fps) : '',
      eventName(c.new), srcText(c.new), eventName(c.old),
      c.old ? timecode(c.old.rec_in, d.from.fps) : '', c.old ? timecode(c.old.rec_out, d.from.fps) : '',
      String(c.head || ''), String(c.tail || ''), String(c.length || ''), String(c.shift || ''),
      c.vfx.join(' '), c.music.join(' '),
      [c.over ? `over ${c.over}` : '', c.overlay ? 'overlay (title, graphic or PIP)' : ''].filter(Boolean).join('; '),
    ])
  })
  return rows.map((r) => r.map(q).join(',')).join('\n')
}
