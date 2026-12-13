'use client'

/**
 * Continuity (fork): the editor's scene-by-scene list for this cut, in cut
 * order: number, heading, day/night, a one-line summary, story day, page
 * count in eighths, reel, where it plays, how long, and its status.
 * Omitted scenes sit struck through where the script had them (or hidden);
 * reshoots and new scenes are marked. Built from the scripts picked in the
 * cut's Transcript tab, placed by matching the transcript to their
 * dialogue; Claude writes the summaries if AI is on. What people type is
 * kept through rebuilds; earlier versions' continuities stay in History.
 */
import * as React from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import useSWR from 'swr'
import * as Popover from '@radix-ui/react-popover'
import { ArrowLeft, ChevronDown, History, Loader2, Printer, Sparkles } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { timecode } from '@/lib/cue-sheet'
import { cn } from '@/lib/utils'

type Status = 'in_cut' | 'omitted' | 'reshoot' | 'new' | 'not_in_cut' | 'unplaced' | 'moved'
interface Row {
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
  edit: { summary?: string; story_day?: string; notes?: string; status?: string }
  was: { status: Status | null; start?: number | null } | null
}
interface Doc {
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
type Member = { user_id: string; role: string }

const STATUS: Record<Status, { label: string; className: string }> = {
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

function mmss(seconds: number) {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
}

/** Cut order: placed scenes by where they play; the rest where the script
 *  had them; later scripts' scenes not in the cut at the end. */
function ordered(rows: Row[]): { row: Row; moved: boolean }[] {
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

export default function ContinuityPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  const historyId = useSearchParams().get('history')
  const { user, isSuperAdmin } = useAuthStore()
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const { data: asset } = useSWR<{ name: string }>(`/assets/${assetId}`, (k: string) => api.get<{ name: string }>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const canEdit = (role === 'owner' || role === 'editor') && !historyId
  const key = historyId ? `/continuity-history/${historyId}` : `/assets/${assetId}/continuity`
  const { data: doc, mutate } = useSWR<Doc>(key, (k: string) => api.get<Doc>(k))
  const { data: history } = useSWR<{ id: string; version_number: number | null; built_at: string | null; scenes: number }[]>(
    `/assets/${assetId}/continuity/history`,
    (k: string) => api.get<{ id: string; version_number: number | null; built_at: string | null; scenes: number }[]>(k),
  )
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [hideOmitted, setHideOmitted] = React.useState(false)
  const [withAi, setWithAi] = React.useState(true)
  const viewer = `/projects/${projectId}/assets/${assetId}`

  const build = async () => {
    setBusy(true)
    setError(null)
    try {
      await mutate(await api.post<Doc>(`/assets/${assetId}/continuity/build`, { summaries: withAi }), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't build the continuity")
    } finally {
      setBusy(false)
    }
  }
  const edit = async (row: Row, change: Partial<Row['edit']>) => {
    void mutate(
      (cur) => cur && { ...cur, rows: cur.rows.map((r) => (r.key === row.key ? { ...r, edit: { ...r.edit, ...change } } : r)) },
      { revalidate: false },
    )
    try {
      await api.patch(`/assets/${assetId}/continuity/rows`, { key: row.key, ...change })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't save that")
      void mutate()
    }
  }

  const imp = doc?.import ?? null
  const fps = imp?.fps || 24
  const reelAt = (t: number | null) => {
    if (t === null || !imp?.reels?.length) return null
    const frame = imp.start_frame + Math.round(t * fps) - (imp.frame_offset ?? 0)
    let reel = imp.reels[0].reel
    for (const r of [...imp.reels].sort((a, b) => a.frame - b.frame)) if (frame >= r.frame) reel = r.reel
    return reel
  }
  const tcOf = (t: number) => (imp ? timecode(imp.start_frame + Math.round(t * fps), Math.round(fps)) : mmss(t))
  const all = doc ? ordered(doc.rows) : []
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

  return (
    <div className="absolute inset-0 flex flex-col bg-bg-primary print:static print:block">
      <div className="mx-auto flex min-h-0 w-full max-w-[1500px] flex-1 flex-col px-4 py-5 sm:px-6 print:block">
        <div className="mb-3 flex flex-wrap items-center gap-2 print:hidden">
          <Link href={viewer} className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
            <ArrowLeft className="h-4 w-4" /> Back to video
          </Link>
          <div className="flex-1" />
          {history && history.length > 0 && (
            <Popover.Root>
              <Popover.Trigger asChild>
                <Button variant="secondary" size="sm">
                  <History className="mr-1.5 h-3.5 w-3.5" />
                  {historyId ? `Version ${doc?.version_number ?? ''}` : 'History'}
                  <ChevronDown className="ml-1 h-3.5 w-3.5 opacity-60" />
                </Button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content align="end" sideOffset={6} className="z-50 w-64 rounded-xl border border-white/10 bg-[#1a1a1f] p-1.5 shadow-2xl">
                  <Link href={`/projects/${projectId}/assets/${assetId}/continuity`} className={cn('block rounded-lg px-2.5 py-2 text-sm text-text-primary hover:bg-white/5', !historyId && 'bg-white/5')}>
                    Current
                  </Link>
                  {history.map((h) => (
                    <Link key={h.id} href={`/projects/${projectId}/assets/${assetId}/continuity?history=${h.id}`}
                      className={cn('block rounded-lg px-2.5 py-2 text-sm text-text-primary hover:bg-white/5', historyId === h.id && 'bg-white/5')}>
                      Version {h.version_number ?? '?'}
                      <span className="block text-[11px] text-text-tertiary">
                        {h.scenes} scenes{h.built_at ? ` · ${new Date(h.built_at).toLocaleDateString()}` : ''}
                      </span>
                    </Link>
                  ))}
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          )}
          {doc && doc.rows.length > 0 && (
            <label className="flex items-center gap-1.5 text-sm text-text-secondary">
              <input type="checkbox" className="accent-[var(--accent)]" checked={hideOmitted} onChange={(e) => setHideOmitted(e.target.checked)} />
              Hide omitted
            </label>
          )}
          {canEdit && doc?.can_build && (
            <>
              {doc.ai && (
                <label className="flex items-center gap-1.5 text-sm text-text-secondary" title="Claude writes the one-line summaries (about a cent for a feature)">
                  <input type="checkbox" className="accent-[var(--accent)]" checked={withAi} onChange={(e) => setWithAi(e.target.checked)} />
                  AI summaries
                </label>
              )}
              <Button size="sm" onClick={build} disabled={busy}>
                {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}
                {busy ? 'Building…' : doc.rows.length ? 'Rebuild' : 'Build continuity'}
              </Button>
            </>
          )}
          {doc && doc.rows.length > 0 && (
            <Button variant="secondary" size="sm" onClick={() => window.print()}>
              <Printer className="mr-1.5 h-3.5 w-3.5" /> Print / PDF
            </Button>
          )}
        </div>

        <h1 className="text-lg font-semibold text-text-primary print:text-black">Continuity</h1>
        <p className="mt-0.5 text-sm text-text-tertiary print:text-black">
          {asset?.name ?? ''}
          {doc && doc.rows.length > 0 &&
            ` · ${playing.length} scenes in the cut · ${mmss(total)}${omittedCount ? ` · ${omittedCount} omitted` : ''}`}
          {doc?.scripts?.length ? ` · from ${doc.scripts.map((s) => s.name).join(', ')}` : ''}
        </p>
        {reels.size > 1 && (
          <p className="mt-1 flex flex-wrap gap-3 text-xs text-text-tertiary print:text-black">
            {[...reels.entries()].sort((a, b) => a[0] - b[0]).map(([r, t]) => (
              <span key={r}>Reel {r}: {mmss(t)}</span>
            ))}
          </p>
        )}
        {historyId && <p className="mt-2 text-sm text-amber-300 print:hidden">An earlier version&apos;s continuity: read only.</p>}
        {doc?.compared_to && !historyId && (
          <p className="mt-1 text-xs text-text-tertiary print:hidden">
            Changes marked against version {doc.compared_to.version_number ?? '?'}&apos;s continuity.
          </p>
        )}
        {error && <p className="mt-2 text-sm text-status-error">{error}</p>}

        {!doc && <p className="mt-8 text-sm text-text-tertiary">Loading…</p>}
        {doc && doc.rows.length === 0 && (
          <div className="mt-8 rounded-xl border border-dashed border-border p-8 text-sm text-text-tertiary">
            {doc.missing === 'transcript' ? (
              <>Transcribe this cut first: open it and use the <Link href={viewer} className="text-accent hover:underline">Transcript tab</Link>.</>
            ) : doc.missing === 'scripts' ? (
              <>Pick the scripts (the original first, then any reshoot or new-scene scripts) in the cut&apos;s <Link href={viewer} className="text-accent hover:underline">Transcript tab</Link>.</>
            ) : canEdit ? (
              'Build the continuity: scenes from the scripts, placed in the cut by matching the transcript to their dialogue.'
            ) : (
              'No continuity yet.'
            )}
          </div>
        )}

        {doc && doc.rows.length > 0 && (
          <div className="mt-4 min-h-[12rem] flex-1 overflow-auto rounded-xl border border-border print:overflow-visible print:border-0">
            <table className="w-full min-w-[1100px] border-collapse text-sm print:min-w-0 print:text-[10pt]">
              <thead className="sticky top-0 z-10 print:static">
                <tr className="bg-bg-secondary text-left text-[11px] uppercase tracking-wider text-text-tertiary print:bg-white print:text-black">
                  {['#', 'Scene', 'D/N', 'Summary', 'Story day', 'Pgs', 'Reel', 'In', 'Dur', 'Status', 'Notes'].map((h) => (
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
                    <tr key={r.key} className={cn('border-t border-border align-top print:border-black/20', gone && 'text-text-tertiary')}>
                      <td className={cn('px-3 py-2 font-mono text-xs', gone && 'line-through')}>{r.number || (r.script_index > 0 ? 'R' : r.seq)}</td>
                      <td className={cn('px-3 py-2', gone && 'line-through')}>
                        <div className="text-[13px] font-medium text-text-primary print:text-black">{r.heading}</div>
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
                          onSave={(v) => edit(r, { summary: v })}
                        />
                      </td>
                      <td className="w-24 px-1 py-1"><Cell value={r.edit.story_day ?? ''} placeholder="Day 1" disabled={!canEdit} onSave={(v) => edit(r, { story_day: v })} /></td>
                      <td className="px-3 py-2 font-mono text-xs">{eighthsLabel(r.eighths)}</td>
                      <td className="px-3 py-2 text-xs">{reelAt(r.start) ?? ''}</td>
                      <td className="px-3 py-2 font-mono text-xs">
                        {r.start !== null ? (
                          <Link href={`${viewer}?t=${r.start.toFixed(2)}`} className="text-text-secondary hover:text-accent print:text-black">{tcOf(r.start)}</Link>
                        ) : '—'}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">{r.start !== null && r.end !== null ? mmss(r.end - r.start) : ''}</td>
                      <td className="px-2 py-2">
                        {canEdit ? (
                          <select
                            value={r.edit.status ?? ''}
                            onChange={(e) => edit(r, { status: e.target.value })}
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
                      <td className="min-w-[10rem] px-1 py-1"><Cell value={r.edit.notes ?? ''} disabled={!canEdit} onSave={(v) => edit(r, { notes: v })} /></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {doc && doc.rows.length > 0 && (
          <p className="mt-2 text-xs text-text-tertiary print:hidden">
            Scenes are placed where their dialogue plays; scenes without dialogue can&apos;t be, so set their status by hand.
            Summaries, story days, notes and status you set are kept when it&apos;s rebuilt.
            {doc.built_at && ` Built ${new Date(doc.built_at).toLocaleString()}.`}
          </p>
        )}
      </div>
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
