'use client'

/**
 * The continuity table (fork), shared by the cut's Continuity page and
 * tracker links: scenes in cut order, omitted ones struck through where the
 * script had them, reshoots and new scenes marked, reel subtotals.
 */
import { SceneRefPicker } from '@/components/editorial/scene-ref-picker'
import { SceneLookup } from '@/components/editorial/scene-lookup'
import * as React from 'react'
import { Play } from 'lucide-react'
import Link from 'next/link'
import { timecode } from '@/lib/cue-sheet'
import { BackToPlayhead } from '@/components/editorial/back-to-playhead'
import { usePlayheadRows } from '@/hooks/use-playhead-rows'
import { playheadKey } from '@/lib/playhead'
import { cn } from '@/lib/utils'
import { useCutRate } from '@/lib/vfx'
import { FALLBACK_FPS } from '@/lib/frame-rate'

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
  edit: {
    summary?: string; story_day?: string; notes?: string; status?: string; thumb_t?: string
    /** Over what the script said (fork): everything shown is editable. */
    number?: string; heading?: string; dn?: string; characters?: string
    /** The scene on the scene list it's matched to (fork): "<script id>::<key>". */
    scene_ref?: string
    /** Which of summary and story day are this cut's own (fork); the rest
     *  come from the scene list, shared by every cut. */
    _own?: string[]
    /** Save to this cut only, not the scene list (fork). */
    this_cut_only?: boolean
  }
  was: { status: Status | null; start?: number | null } | null
  /** A scene of the cut's own, combined from these rows (fork). */
  group?: string
  members?: { key: string; number: string; heading: string }[]
}
/** Rows next to each other in the cut, combined into one scene (fork). */
export interface Group {
  id: string
  keys: string[]
  number?: string
  heading?: string
  summary?: string
  story_day?: string
  notes?: string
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
  groups?: Group[]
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


/** Each group's rows, still one after another in the cut, as one scene
 *  (as services/continuity.combine does for the exports). */
export function combineRows(list: { row: Row; moved: boolean }[], groups: Group[]): { row: Row; moved: boolean }[] {
  let out = [...list]
  for (const g of groups) {
    const at = out.map((o, i) => (g.keys.includes(o.row.key) ? i : -1)).filter((i) => i >= 0)
    if (at.length < 2 || at.length !== g.keys.length || at[at.length - 1] - at[0] !== at.length - 1) continue
    const members = out.slice(at[0], at[at.length - 1] + 1).map((o) => o.row)
    const starts = members.map((m) => m.start).filter((x): x is number => x !== null)
    const ends = members.map((m) => m.end).filter((x): x is number => x !== null)
    const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))]
    const row: Row = {
      ...members[0],
      key: `grp:${g.id}`,
      group: g.id,
      number: g.number ?? '',
      heading: g.heading || uniq(members.map((m) => m.heading)).join(' / '),
      dn: uniq(members.map((m) => m.dn)).join('/'),
      eighths: members.reduce((a, m) => a + (m.eighths || 0), 0),
      characters: uniq(members.flatMap((m) => m.characters)),
      action: '',
      summary: '',
      status: 'in_cut',
      replaces: null,
      start: starts.length ? Math.min(...starts) : null,
      end: ends.length ? Math.max(...ends) : null,
      part: undefined,
      parts: undefined,
      edit: { summary: g.summary, story_day: g.story_day, notes: g.notes },
      was: null,
      members: members.map((m) => ({ key: m.key, number: m.number, heading: m.heading })),
    }
    out = [...out.slice(0, at[0]), { row, moved: false }, ...out.slice(at[at.length - 1] + 1)]
  }
  return out
}

/** Totals for the header line: scenes playing, running time, omitted, reels. */
export function continuityTotals(doc: Doc, hideOmitted: boolean, pictureFps?: number) {
  const imp = doc.import
  // The picture's exact rate when known (23.976 where the AAF says "24").
  const fps = pictureFps || imp?.fps || FALLBACK_FPS
  const reelAt = (t: number | null) => {
    if (t === null || !imp?.reels?.length) return null
    const frame = imp.start_frame + Math.round(t * fps) - (imp.frame_offset ?? 0)
    let reel = imp.reels[0].reel
    for (const r of [...imp.reels].sort((a, b) => a.frame - b.frame)) if (frame >= r.frame) reel = r.reel
    return reel
  }
  const all = combineRows(ordered(doc.rows), doc.groups ?? [])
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

export function ContinuitySummary({ doc, name }: { doc: Doc; name?: React.ReactNode }) {
  const { playing, total, omittedCount, reels } = continuityTotals(doc, false)
  return (
    <>
      <p className="mt-0.5 text-sm text-text-tertiary print:text-black">
        {name ?? ''}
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
  doc, canEdit, hideOmitted, viewer, historyView, edit, thumb, onPlay, onLocate, monitor, onCombine, onUncombine, lookup,
}: {
  /** Find a scene in the scripts to fill a summary (fork); none on links. */
  lookup?: { projectId: string; assetId: string }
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
  onLocate?: (seconds: number) => void
  monitor?: React.RefObject<{ video: () => HTMLVideoElement | null } | null>
  /** Combine rows next to each other into a scene of the cut's own (fork). */
  onCombine?: (keys: string[]) => Promise<void> | void
  onUncombine?: (groupId: string) => void
}) {
  const imp = doc.import
  // Scene times are the picture's seconds: counted back to the AAF's frames
  // at the picture's exact rate (fork), 23.976 where the AAF says "24".
  const fps = useCutRate(lookup?.assetId, lookup ? doc.version_id : null, imp ? { fps: imp.fps || FALLBACK_FPS, start_frame: imp.start_frame } : null)
  const { reelAt, statusOf, shown } = continuityTotals(doc, hideOmitted, fps)
  const tcOf = (t: number) => (imp ? timecode(imp.start_frame + Math.round(t * fps), Math.round(fps)) : mmss(t))
  const historyId = historyView
  const save = (row: Row, change: Partial<Row['edit']> & { number?: string; heading?: string; scene_ref?: string }) => edit?.(row, change)
  // Rows picked to combine: they must play one after another.
  const [sel, setSel] = React.useState<string[]>([])
  const picking = !!onCombine && canEdit && !historyId
  const at = sel.map((k) => shown.findIndex((o) => o.row.key === k)).filter((i) => i >= 0).sort((a, b) => a - b)
  const together = at.length >= 2 && at[at.length - 1] - at[0] === at.length - 1
  // The scene at the universal playhead (fork): marked and kept in view.
  // Its In and Out are seconds into the cut's video, as its In links are.
  const playListRef = React.useRef<HTMLDivElement>(null)
  const playRows = shown.map((o) => ({ in: o.row.start ?? Infinity, out: o.row.end ?? o.row.start ?? -Infinity }))
  const { live: playLive, selector: playSelector } = usePlayheadRows({
    playKey: playheadKey(lookup?.assetId, doc.version_id),
    rows: playRows,
    monitor,
    frameAt: (t) => t,
    listRef: playListRef,
    rowSelector: (i) => `[data-collab-row="${CSS.escape(shown[i]?.row.key ?? '')}"]`,
  })
  const playLiveKeys = new Set(playLive.map((i) => shown[i]?.row.key))
  return (
    <>
      {picking && sel.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-bg-secondary px-3 py-2 text-xs text-text-secondary print:hidden">
          <span className="font-medium text-text-primary">{sel.length} picked</span>
          {together ? (
            <button
              type="button"
              onClick={async () => {
                const keys = at.map((i) => shown[i].row.key)
                await onCombine?.(keys)
                setSel([])
              }}
              className="rounded-md bg-accent px-2.5 py-1 font-medium text-white hover:bg-accent/90"
            >
              Combine into one scene
            </button>
          ) : (
            <span>{sel.length < 2 ? 'Pick the rows next to it that belong to the same scene.' : 'Pick rows that play one after another.'}</span>
          )}
          <span className="text-text-tertiary">Then give it its number and heading in its row.</span>
          <span className="flex-1" />
          <button type="button" onClick={() => setSel([])} className="rounded px-1.5 py-0.5 hover:bg-bg-hover">Clear</button>
        </div>
      )}
          <div ref={playListRef} className="ff-dock-room mt-4 min-h-[12rem] flex-1 overflow-auto rounded-xl border border-border print:overflow-visible print:border-0">
            <table className="w-full min-w-[1100px] border-collapse text-sm print:min-w-0 print:text-[10pt]">
              <thead className="sticky top-0 z-10 print:static">
                <tr className="bg-bg-secondary text-left text-[11px] uppercase tracking-wider text-text-tertiary print:bg-white print:text-black">
                  {[...(picking ? [' '] : []), ...(thumb || onPlay ? [''] : []), '#', 'Scene', 'D/N', 'Summary', 'Story day', 'Pgs', 'Reel', 'In', 'Dur', 'Status', 'Notes'].map((h) => (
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
                    <tr key={r.key} onClick={(e) => {
                      if (r.start !== null && !(e.target as HTMLElement).closest('button,a,textarea,input,select,[contenteditable]')) onLocate?.(r.start)
                    }} data-collab-row={r.key} className={cn('border-t border-border align-top print:border-black/20', gone && 'text-text-tertiary', r.group && 'bg-accent/[0.04]', playLiveKeys.has(r.key) && 'shadow-[inset_2px_0_0_var(--accent)]')}>
                      {picking && (
                        <td className="w-8 px-2 py-2.5 print:hidden">
                          {!r.group && r.start !== null && (
                            <input
                              type="checkbox"
                              aria-label={`Pick ${r.heading} to combine`}
                              className="accent-[var(--accent)]"
                              checked={sel.includes(r.key)}
                              onChange={(e) => setSel((p) => (e.target.checked ? [...p, r.key] : p.filter((k) => k !== r.key)))}
                            />
                          )}
                        </td>
                      )}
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
                      {(() => {
                        const live = canEdit && !historyId
                        const number = r.edit.number ?? r.number
                        const heading = r.edit.heading ?? r.heading
                        const dn = r.edit.dn ?? r.dn
                        const who = r.edit.characters ?? r.characters.slice(0, 8).join(', ')
                        // A scene from a later script (a revision): say which, briefly.
                        const rev = r.script_index > 0 && !r.group ? r.script.replace(/^.*?script\s*[-–]\s*/i, '') : ''
                        return (
                          <>
                            <td className={cn('w-20 px-1 py-1 font-mono text-xs', gone && 'line-through')}>
                              {live ? (
                                <Cell value={number} placeholder={r.group ? 'No.' : String(r.seq)} onSave={(v) => save(r, { number: v })} />
                              ) : (
                                <div className="px-2 py-1">{number || (r.group ? '' : r.script_index > 0 ? 'R' : r.seq)}</div>
                              )}
                            </td>
                            <td className={cn('min-w-[14rem] px-1 py-1', gone && 'line-through')}>
                              <div className="flex items-start gap-1">
                                <div className="min-w-0 flex-1 text-[13px] font-medium text-text-primary print:text-black">
                                  {live ? <Cell value={heading} placeholder="Scene heading" onSave={(v) => save(r, { heading: v })} /> : <div className="px-2 py-1">{heading}</div>}
                                </div>
                                {live && lookup && !r.group && doc.scripts?.length ? (
                                  <SceneRefPicker
                                    projectId={lookup.projectId}
                                    scripts={doc.scripts}
                                    current={r.edit.scene_ref}
                                    onPick={(c) => save(r, c)}
                                  />
                                ) : null}
                                {(r.parts ?? 1) > 1 && (
                                  <span className="mt-1.5 shrink-0 rounded bg-white/10 px-1 py-px text-[10px] font-normal text-text-secondary print:bg-transparent" title="The scene plays in more than one place in the cut">
                                    part {r.part ?? 1} of {r.parts}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-start gap-1 text-[11px] text-text-tertiary">
                                <span className="shrink-0 px-2 py-1">Cast</span>
                                <div className="min-w-0 flex-1">
                                  {live && !r.group ? (
                                    <Cell value={who} placeholder="Characters in the scene" small onSave={(v) => save(r, { characters: v })} />
                                  ) : (
                                    <div className="py-1">{who}</div>
                                  )}
                                </div>
                              </div>
                              {rev && (
                                <span className="ml-2 inline-block rounded bg-amber-500/10 px-1.5 py-px text-[10px] text-amber-200/80" title={`From ${r.script}`}>
                                  {rev}
                                </span>
                              )}
                              {r.members && (
                                <div className="px-2 pt-1 text-[11px] text-text-tertiary">
                                  From {r.members.map((m) => `${m.number ? `${m.number} ` : ''}${m.heading}`).join(' · ')}
                                  {onUncombine && live && (
                                    <button type="button" onClick={() => onUncombine(r.group!)} className="ml-2 text-accent hover:underline print:hidden">
                                      Uncombine
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="w-24 px-1 py-1 text-xs">
                              {live && !r.group ? <Cell value={dn} placeholder="D/N" small onSave={(v) => save(r, { dn: v })} /> : <div className="px-2 py-1">{dn}</div>}
                            </td>
                          </>
                        )
                      })()}
                      <td className={cn('min-w-[18rem] px-1 py-1', gone && 'line-through')}>
                        <div className="flex items-start gap-0.5">
                          <div className="min-w-0 flex-1">
                            <Cell
                              value={r.edit.summary ?? r.summary ?? ''}
                              placeholder={r.action}
                              disabled={!canEdit}
                              onSave={(v) => save(r, { summary: v, this_cut_only: !!r.edit._own?.includes('summary') })}
                            />
                          </div>
                          {canEdit && !r.group && (r.edit.summary ?? '') && (
                            <WhoseToggle own={!!r.edit._own?.includes('summary')} onChange={(own) => save(r, { summary: r.edit.summary ?? '', this_cut_only: own })} />
                          )}
                          {canEdit && lookup && (
                            <SceneLookup
                              projectId={lookup.projectId}
                              assetId={lookup.assetId}
                              initial={r.heading}
                              onPick={(v) => save(r, { summary: v })}
                              className="mt-0.5 shrink-0"
                            />
                          )}
                        </div>
                      </td>
                      <td className="w-24 px-1 py-1">
                        <div className="flex items-start gap-0.5">
                          <div className="min-w-0 flex-1">
                            <Cell value={r.edit.story_day ?? ''} placeholder="Day 1" disabled={!canEdit} onSave={(v) => save(r, { story_day: v, this_cut_only: !!r.edit._own?.includes('story_day') })} />
                          </div>
                          {canEdit && !r.group && (r.edit.story_day ?? '') && (
                            <WhoseToggle own={!!r.edit._own?.includes('story_day')} onChange={(own) => save(r, { story_day: r.edit.story_day ?? '', this_cut_only: own })} />
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">{eighthsLabel(r.eighths)}</td>
                      <td className="px-3 py-2 text-xs">{reelAt(r.start) ?? ''}</td>
                      <td className="px-3 py-2 font-mono text-xs">
                        {r.start !== null && viewer ? (
                          <Link href={`${viewer}?t=${r.start.toFixed(2)}`} className="text-text-secondary hover:text-accent print:text-black">{tcOf(r.start)}</Link>
                        ) : r.start !== null ? tcOf(r.start) : '—'}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">{r.start !== null && r.end !== null ? mmss(r.end - r.start) : ''}</td>
                      <td className="px-2 py-2">
                        {r.group ? (
                          <span className={cn('rounded-full px-2 py-0.5 text-[11px]', STATUS.in_cut.className)}>Cut scene</span>
                        ) : canEdit ? (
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
            <BackToPlayhead finder={{
              data: shown, count: shown.length,
              fields: i => { const r = shown[i]; return [r.row.number,r.row.heading,r.row.edit.notes] },
              target: i => `[data-collab-row="${CSS.escape(shown[i].row.key)}"]`,
            }} listRef={playListRef} selector={playSelector} />
          </div>
    </>
  )
}

function Cell({ value, placeholder, disabled, small, onSave }: { value: string; placeholder?: string; disabled?: boolean; small?: boolean; onSave: (v: string) => void }) {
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
      className={cn('w-full resize-none rounded-md border border-transparent bg-transparent px-2 py-1', small ? 'text-[11px] text-text-tertiary' : 'text-sm text-text-primary', 'outline-none placeholder:italic placeholder:text-text-tertiary/70 hover:border-border focus:border-accent focus:bg-bg-secondary print:text-black')}
    />
  )
}


/**
 * Whose a summary or story day is (fork): the scene list's, shown in every
 * cut built from the script, or this cut's own. Click to switch.
 */
function WhoseToggle({ own, onChange }: { own: boolean; onChange: (own: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!own)}
      title={own ? 'This cut only: click to put it on the scene list, for every cut' : 'From the scene list, in every cut: click to keep a version for this cut only'}
      className={cn(
        'mt-1 shrink-0 rounded px-1 py-px text-[9px] font-medium uppercase tracking-wide print:hidden',
        own ? 'bg-amber-500/15 text-amber-300' : 'text-text-tertiary hover:bg-white/5 hover:text-text-secondary',
      )}
    >
      {own ? 'This cut' : 'All cuts'}
    </button>
  )
}
