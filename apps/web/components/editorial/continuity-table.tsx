'use client'

/**
 * The continuity table (fork), shared by the cut's Continuity page and
 * tracker links: scenes in cut order, omitted ones struck through where the
 * script had them, reshoots and new scenes marked, reel subtotals.
 */
import * as React from 'react'
import { Play } from 'lucide-react'
import Link from 'next/link'
import { timecode } from '@/lib/cue-sheet'
import { cn } from '@/lib/utils'

export type Status = 'in_cut' | 'omitted' | 'reshoot' | 'new' | 'not_in_cut' | 'unplaced' | 'moved'
export interface Row {
  key: string
  script: string
  script_index: number
  seq: number
  number: string
  heading: string
  dn: string
  page: number
  eighths: number
  characters: string[]
  action: string
  summary?: string
  status: Status
  replaces: string | null
  start: number | null
  end: number | null
  /** A later part of a scene that plays in more than one place (2, 3 …). */
  part?: number
  /** How many places the scene plays in. */
  parts?: number
  edit: { summary?: string; story_day?: string; notes?: string; status?: string; thumb_t?: string }
  was: { status: Status | null; start?: number | null } | null
}
export interface Doc {
  rows: Row[]
  built_at: string | null
  scripts: { id: string; name: string }[]
  version_id: string | null
  version_number?: number | null
  can_build: boolean
  missing: 'transcript' | 'scripts' | null
  import: { fps: number; start_frame: number; reels: { reel: number; frame: number }[]; frame_offset?: number | null } | null
  ai: boolean
  compared_to: { id: string; version_number: number | null; built_at: string | null } | null
}

export const STATUS: Record<Status, { label: string; className: string }> = {
  in_cut: { label: 'In', className: 'bg-emerald-500/15 text-emerald-300' },
  moved: { label: 'Moved', className: 'bg-sky-500/15 text-sky-300' },
  omitted: { label: 'Omitted', className: 'bg-red-500/15 text-red-300' },
  reshoot: { label: 'Reshoot', className: 'bg-violet-500/20 text-violet-300' },
  new: { label: 'New', className: 'bg-amber-500/20 text-amber-300' },
  not_in_cut: { label: 'Not in cut', className: 'bg-white/10 text-text-tertiary' },
  unplaced: { label: 'Not placed', className: 'bg-white/10 text-text-tertiary' },
}

function eighthsLabel(n: number) {
  const whole = Math.floor(n / 8)
  const rest = n % 8
  return `${whole ? whole : ''}${whole && rest ? ' ' : ''}${rest ? `${rest}/8` : ''}` || '0'
}

export function mmss(seconds: number) {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
}

/** Cut order: placed scenes by where they play; the rest where the script
 *  had them; later scripts' scenes not in the cut at the end. */
export function ordered(rows: Row[]): { row: Row; moved: boolean }[] {
  const placed = rows.filter((r) => r.start !== null).sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
  const out: { row: Row; moved: boolean }[] = []
  let maxSeq = -1
  for (const r of placed) {
    const moved = r.script_index === 0 && r.seq < maxSeq
    if (r.script_index === 0) maxSeq = Math.max(maxSeq, r.seq)
    out.push({ row: r, moved })
  }
  const original = rows.filter((r) => r.script_index === 0).sort((a, b) => a.seq - b.seq)
  for (const r of original) {
    if (r.start !== null) continue
    // After the scene the script has before it (placed or already put back).
    let at = -1
    for (let s = r.seq - 1; s >= 1 && at < 0; s--) at = out.findIndex((o) => o.row.script_index === 0 && o.row.seq === s)
    out.splice(at + 1, 0, { row: r, moved: false })
  }
  for (const r of rows) if (r.script_index > 0 && r.start === null) out.push({ row: r, moved: false })
  return out
}


/** Totals for the header line: scenes playing, running time, omitted, reels. */
export function continuityTotals(doc: Doc, hideOmitted: boolean) {
  const imp = doc.import
  const fps = imp?.fps || 24
  const reelAt = (t: number | null) => {
    if (t === null || !imp?.reels?.length) return null
    const frame = imp.start_frame + Math.round(t * fps) - (imp.frame_offset ?? 0)
    let reel = imp.reels[0].reel
    for (const r of [...imp.reels].sort((a, b) => a.frame - b.frame)) if (frame >= r.frame) reel = r.reel
    return reel
  }
  const all = ordered(doc.rows)
  const statusOf = (o: { row: Row; moved: boolean }): Status =>
    ((o.row.edit.status as Status) || (o.moved ? 'moved' : o.row.status)) as Status
  const shown = all.filter((o) => !(hideOmitted && ['omitted', 'not_in_cut', 'unplaced'].includes(statusOf(o))))
  const playing = all.filter((o) => o.row.start !== null)
  const total = playing.reduce((a, o) => a + ((o.row.end ?? 0) - (o.row.start ?? 0)), 0)
  const omittedCount = all.filter((o) => statusOf(o) === 'omitted').length
  const reels = new Map<number, number>()
  for (const o of playing) {
    const r = reelAt(o.row.start)
    if (r !== null) reels.set(r, (reels.get(r) ?? 0) + ((o.row.end ?? 0) - (o.row.start ?? 0)))
  }
  return { reelAt, statusOf, shown, playing, total, omittedCount, reels, fps }
}

export function ContinuitySummary({ doc, name, href }: { doc: Doc; name?: string; href?: string }) {
  const { playing, total, omittedCount, reels } = continuityTotals(doc, false)
  return (
    <>
      <p className="mt-0.5 text-sm text-text-tertiary print:text-black">
        {href && name ? <Link href={href} className="hover:text-text-primary hover:underline print:no-underline" title="Open the cut">{name}</Link> : name ?? ''}
        {doc.rows.length > 0 && `${name ? ' · ' : ''}${playing.length} scenes in the cut · ${mmss(total)}${omittedCount ? ` · ${omittedCount} omitted` : ''}`}
        {doc.scripts?.length ? ` · from ${doc.scripts.map((s) => s.name).join(', ')}` : ''}
      </p>
      {reels.size > 1 && (
        <p className="mt-1 flex flex-wrap gap-3 text-xs text-text-tertiary print:text-black">
          {[...reels.entries()].sort((a, b) => a[0] - b[0]).map(([r, t]) => (
            <span key={r}>Reel {r}: {mmss(t)}</span>
          ))}
        </p>
      )}
    </>
  )
}

/** Where a scene's thumbnail is taken: the chosen frame, else a second in
 *  (or halfway, for a short one). */
export function thumbAt(r: Row): number | null {
  if (r.start === null) return null
  const chosen = r.edit.thumb_t ? Number(r.edit.thumb_t) : NaN
  if (Number.isFinite(chosen)) return chosen
  const len = (r.end ?? r.start) - r.start
  return r.start + Math.min(1, Math.max(0, len / 2))
}

export function ContinuityTable({
  doc, canEdit, hideOmitted, viewer, historyView, edit, thumb, onPlay,
}: {
  doc: Doc
  canEdit: boolean
  hideOmitted: boolean
  /** The cut's viewer, for In links (none on tracker links). */
  viewer?: string
  historyView?: boolean
  edit?: (row: Row, change: Partial<Row['edit']>) => void
  /** A still of the cut at these seconds. */
  thumb?: (seconds: number) => React.ReactNode
  /** Quick look at the scene in the cut. */
  onPlay?: (row: Row) => void
}) {
  const { reelAt, statusOf, shown } = continuityTotals(doc, hideOmitted)
  const imp = doc.import
  const fps = imp?.fps || 24
  const tcOf = (t: number) => (imp ? timecode(imp.start_frame + Math.round(t * fps), Math.round(fps)) : mmss(t))
  const historyId = historyView
  const save = (row: Row, change: Partial<Row['edit']>) => edit?.(row, change)
  return (
          <div className="mt-4 min-h-[12rem] flex-1 overflow-auto rounded-xl border border-border print:overflow-visible print:border-0">
            <table className="w-full min-w-[1100px] border-collapse text-sm print:min-w-0 print:text-[10pt]">
              <thead className="sticky top-0 z-10 print:static">
                <tr className="bg-bg-secondary text-left text-[11px] uppercase tracking-wider text-text-tertiary print:bg-white print:text-black">
                  {[...(thumb || onPlay ? [''] : []), '#', 'Scene', 'D/N', 'Summary', 'Story day', 'Pgs', 'Reel', 'In', 'Dur', 'Status', 'Notes'].map((h) => (
                    <th key={h} className="px-3 py-2 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((o) => {
                  const r = o.row
                  const st = statusOf(o)
                  const gone = ['omitted', 'not_in_cut', 'unplaced'].includes(st)
                  const changed = r.was && !historyId
                    ? r.was.status === null
                      ? 'new since last version'
                      : r.was.status !== r.status && (r.status === 'omitted' || r.was.status === 'omitted')
                        ? r.status === 'omitted' ? 'newly omitted' : 'back in'
                        : null
                    : null
                  return (
                    <tr key={r.key} data-collab-row={r.key} className={cn('border-t border-border align-top print:border-black/20', gone && 'text-text-tertiary')}>
                      {(thumb || onPlay) && (
                        <td className="w-[7.5rem] px-2 py-1.5">
                          {thumbAt(r) !== null ? (
                            <button
                              type="button"
                              disabled={!onPlay}
                              onClick={() => onPlay?.(r)}
                              title={onPlay ? 'Quick look (the scene in the cut)' : undefined}
                              aria-label={`Quick look at ${r.heading}`}
                              className="group relative block h-[3.75rem] w-28 overflow-hidden rounded-md bg-black/40"
                            >
                              {thumb?.(thumbAt(r)!)}
                              {onPlay && (
                                <span className="absolute inset-0 flex items-center justify-center bg-black/0 transition-colors group-hover:bg-black/40">
                                  <Play className="h-5 w-5 text-white opacity-0 drop-shadow group-hover:opacity-100" />
                                </span>
                              )}
                            </button>
                          ) : (
                            <div className="h-[3.75rem] w-28 rounded-md bg-white/[0.03]" />
                          )}
                        </td>
                      )}
                      <td className={cn('px-3 py-2 font-mono text-xs', gone && 'line-through')}>{r.number || (r.script_index > 0 ? 'R' : r.seq)}</td>
                      <td className={cn('px-3 py-2', gone && 'line-through')}>
                        <div className="text-[13px] font-medium text-text-primary print:text-black">
                          {r.heading}
                          {(r.parts ?? 1) > 1 && (
                            <span className="ml-1.5 rounded bg-white/10 px-1 py-px align-middle text-[10px] font-normal text-text-secondary print:bg-transparent">
                              part {r.part ?? 1} of {r.parts}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-text-tertiary">
                          {r.characters.slice(0, 6).join(', ')}
                          {r.script_index > 0 ? ` · ${r.script}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-xs">{r.dn}</td>
                      <td className={cn('min-w-[18rem] px-1 py-1', gone && 'line-through')}>
                        <Cell
                          value={r.edit.summary ?? r.summary ?? ''}
                          placeholder={r.action}
                          disabled={!canEdit}
                          onSave={(v) => save(r, { summary: v })}
                        />
                      </td>
                      <td className="w-24 px-1 py-1"><Cell value={r.edit.story_day ?? ''} placeholder="Day 1" disabled={!canEdit} onSave={(v) => save(r, { story_day: v })} /></td>
                      <td className="px-3 py-2 font-mono text-xs">{eighthsLabel(r.eighths)}</td>
                      <td className="px-3 py-2 text-xs">{reelAt(r.start) ?? ''}</td>
                      <td className="px-3 py-2 font-mono text-xs">
                        {r.start !== null && viewer ? (
                          <Link href={`${viewer}?t=${r.start.toFixed(2)}`} className="text-text-secondary hover:text-accent print:text-black">{tcOf(r.start)}</Link>
                        ) : r.start !== null ? tcOf(r.start) : '—'}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">{r.start !== null && r.end !== null ? mmss(r.end - r.start) : ''}</td>
                      <td className="px-2 py-2">
                        {canEdit ? (
                          <select
                            value={r.edit.status ?? ''}
                            onChange={(e) => save(r, { status: e.target.value })}
                            className={cn('rounded-full border-0 px-2 py-0.5 text-[11px] outline-none', STATUS[st].className)}
                            title="Change it if the match got it wrong"
                          >
                            <option value="" className="bg-bg-secondary text-text-primary">{STATUS[o.moved ? 'moved' : r.status].label} (found)</option>
                            {(Object.keys(STATUS) as Status[]).map((s) => (
                              <option key={s} value={s} className="bg-bg-secondary text-text-primary">{STATUS[s].label}</option>
                            ))}
                          </select>
                        ) : (
                          <span className={cn('rounded-full px-2 py-0.5 text-[11px]', STATUS[st].className)}>{STATUS[st].label}</span>
                        )}
                        {r.replaces && <div className="mt-1 text-[11px] text-violet-300">replaces {r.replaces}</div>}
                        {changed && <div className="mt-1 text-[11px] text-amber-300 print:hidden">{changed}</div>}
                      </td>
                      <td className="min-w-[10rem] px-1 py-1"><Cell value={r.edit.notes ?? ''} disabled={!canEdit} onSave={(v) => save(r, { notes: v })} /></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
  )
}

function Cell({ value, placeholder, disabled, onSave }: { value: string; placeholder?: string; disabled?: boolean; onSave: (v: string) => void }) {
  const [draft, setDraft] = React.useState(value)
  const [seen, setSeen] = React.useState(value)
  if (value !== seen) {
    setSeen(value)
    setDraft(value)
  }
  if (disabled) return <div className="px-2 py-1">{value || <span className="italic text-text-tertiary">{placeholder}</span>}</div>
  return (
    <textarea
      value={draft}
      placeholder={placeholder}
      rows={Math.min(3, Math.max(1, Math.ceil((draft || placeholder || '').length / 60)))}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft.trim() !== value && onSave(draft.trim())}
      className="w-full resize-none rounded-md border border-transparent bg-transparent px-2 py-1 text-sm text-text-primary outline-none placeholder:italic placeholder:text-text-tertiary/70 hover:border-border focus:border-accent focus:bg-bg-secondary print:text-black"
    />
  )
}
