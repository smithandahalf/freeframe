'use client'

import { changesForReview, downloadSheet } from '@/lib/workspace-tools'
import { useRouteProjectId } from '@/lib/shared-uploads'
import { SessionList } from '@/components/editorial/session-list'

/**
 * Cut history for the VFX and music trackers (fork): pick an older cut to
 * look at, see what changed since the cut before, and a badge on each row.
 */
import { ImportAafButton } from '@/components/editorial/edit-import-controls'
import * as React from 'react'
import Link from 'next/link'
import * as Popover from '@radix-ui/react-popover'
import { useRouter } from 'next/navigation'
import useSWR, { mutate as globalMutate } from 'swr'
import { useKeepReview } from '@/components/editorial/keep-review'
import { ArrowDown, ArrowUp, Check, ChevronDown, History, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { cutLabel, pairUse, useEditHistory, placeKey, type ChangeKind, type CompareInfo, type CutChanges, type CutInfo, type UseChange } from '@/lib/edit-history'
import { duration } from '@/lib/cue-sheet'
import { cn } from '@/lib/utils'

/** Which cut the tracker shows: this video's latest import, or an older one. */
/**
 * A link to a cut that is its video's newest AAF (fork) opens that video's
 * own tracker, live, rather than a read-only copy on another video's page.
 */
export function useLiveCutRedirect(projectId: string, cutId: string | null, page: string) {
  const cuts = useEditHistory(projectId)
  const router = useRouter()
  const { keep } = useKeepReview()
  const keepRef = React.useRef(keep)
  React.useEffect(() => {
    keepRef.current = keep
  })
  React.useEffect(() => {
    if (!cutId || !cuts) return
    const c = cuts.find((x) => x.id === cutId)
    if (!c) return
    const newest = cuts.find((x) => x.asset_id === c.asset_id && x.current) ?? cuts.find((x) => x.asset_id === c.asset_id)
    if (newest?.id === c.id) router.replace(keepRef.current(`/projects/${projectId}/assets/${c.asset_id}/${page}`))
  }, [cutId, cuts, page, projectId, router])
}

export function CutPicker({
  label,
  versionId,
  projectId,
  assetId,
  page,
  selected,
  canEdit = false,
}: {
  projectId: string
  assetId: string
  label?: React.ReactNode
  versionId?: string | null
  /** The tool's page under the asset: 'vfx', 'cue-sheet', 'sync',
   *  'sync?view=opticals', 'adr', 'continuity', 'transcript' (fork). */
  page: string
  selected: string | null
  /** Editors can take a wrong import out of the history. */
  canEdit?: boolean
}) {
  const cuts = useEditHistory(projectId)
  const router = useRouter()
  const { keep, replace } = useKeepReview()
  const [open, setOpen] = React.useState(false)
  const [manage, setManage] = React.useState(false)
  const plain = label ? <span className="ff-cut-label">{label}</span> : null
  if (!cuts?.length) return plain
  const remove = async (c: CutInfo) => {
    const l = cutLabel(c)
    if (!window.confirm(`Take “${l.title}” (${l.detail}) out of the cut history? The video's current lists stay as they are.`)) return
    await api.delete(`/edit-history/${c.id}`).catch(() => {})
    void globalMutate(`/projects/${projectId}/edit-history`)
    if (selected === c.id) {
      const to = keep(`/projects/${projectId}/assets/${assetId}/${page}`)
      if (replace) router.replace(to)
      else router.push(to)
    }
  }
  // The cut this video's trackers show is "current"; everything else is
  // history. The server says which (fork): the list's order can be set by hand.
  const current = cuts.find((c) => c.asset_id === assetId && c.current) ?? cuts.find((c) => c.asset_id === assetId)
  const chosen = selected ? cuts.find(c => c.id === selected) :
    versionId && versionId !== current?.version_id
      ? cuts.find(c => c.asset_id === assetId && c.version_id === versionId)
      : current
  if (cuts.length === 1 && chosen) return plain
  // Each video's newest AAF is that video's own, live tracker: go there.
  // Only an older AAF of the same video (a stack) opens read-only.
  const newestOf = new Map<string, string>()
  for (const c of cuts) if (c.current) newestOf.set(c.asset_id, c.id)
  for (const c of cuts) if (!newestOf.has(c.asset_id)) newestOf.set(c.asset_id, c.id)
  // Put the history in order by hand (fork): cuts imported out of order.
  const key = `/projects/${projectId}/edit-history`
  const shift = async (i: number, by: -1 | 1) => {
    const j = i + by
    if (j < 0 || j >= cuts.length) return
    const next = [...cuts]
    ;[next[i], next[j]] = [next[j], next[i]]
    await globalMutate(key, next, { revalidate: false })
    await api.put(`${key}/order`, { ids: next.map((c) => c.id) }).catch(() => {})
    void globalMutate(key)
  }
  const href = (c: CutInfo) =>
    newestOf.get(c.asset_id) === c.id
      ? `/projects/${projectId}/assets/${c.asset_id}/${page}${page === 'transcript' && c.version_id ? '?version=' + encodeURIComponent(c.version_id) : ''}`
      : `/projects/${projectId}/assets/${c.asset_id}/${page}${page.includes('?') ? '&' : '?'}cut=${c.id}`
  return (
    <Popover.Root open={open} onOpenChange={value=>{setOpen(value); if (!value) setManage(false)}}>
      <Popover.Trigger asChild>
        <button type="button" className="ff-cut-label" aria-label={'Cut history · ' + (chosen ? cutLabel(chosen).title : 'Choose cut')} title="Cut history">
          {label ?? 'Cut history'}
          {chosen?.version_number != null && <span className="shrink-0 text-xs tabular-nums text-text-secondary">v{chosen.version_number}</span>}
          <ChevronDown className="h-3 w-3 shrink-0 opacity-70 print:hidden" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start" collisionPadding={10} aria-label="Cut history"
          onKeyDown={e=>e.stopPropagation()}
          sideOffset={6}
          className="z-[90] max-h-[min(65dvh,var(--radix-popover-content-available-height))] w-96 max-w-[94vw] overflow-y-auto overscroll-contain rounded-xl border border-border bg-bg-secondary p-1.5 shadow-xl"
        >
          <div className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-bg-secondary px-2 py-1.5 text-xs text-text-secondary">
            <span>{manage ? 'Reorder or remove imports' : 'Cut history'}</span>
            {canEdit && <button type="button" className="rounded px-2 py-1 hover:bg-bg-hover hover:text-text-primary" aria-pressed={manage}
              onClick={()=>setManage(m=>!m)}>{manage ? 'Done' : 'Manage cut history'}</button>}
          </div>
          {cuts.map((c, i) => {
            const l = cutLabel(c)
            const on = chosen?.id === c.id
            const details = <>
                <Check className={cn('mt-0.5 h-3.5 w-3.5 shrink-0 text-accent', !on && 'invisible')} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-text-primary">
                    {l.title}
                    {c.id === current?.id && <span className="ml-1.5 text-[11px] text-accent">current</span>}
                  </span>
                  <span className="block truncate text-[11px] text-text-tertiary">{l.detail}</span>
                </span>
                {page === 'vfx' ? (
                  <span className="shrink-0 text-[11px] text-text-tertiary">{c.shot_count ?? 0} shots</span>
                ) : page === 'cue-sheet' ? (
                  <span className="shrink-0 text-[11px] text-text-tertiary">{c.music_count ?? 0} pieces</span>
                ) : null}
            </>
            return (
              <div key={c.id} className={cn('flex items-center gap-1 rounded-lg', on && 'bg-bg-hover')}>
                {canEdit && manage ? <div className="flex min-w-0 flex-1 items-start gap-2 px-2 py-2">{details}</div> :
                  <Link href={keep(href(c))} replace={replace} prefetch={false} scroll={false}
                    aria-current={on ? 'true' : undefined} data-cut-choice={c.id}
                    onClick={e=>{
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
                      if (on) e.preventDefault()
                      setOpen(false)
                    }}
                    className="flex min-w-0 flex-1 items-start gap-2 rounded-lg px-2 py-2 hover:bg-bg-hover">{details}</Link>}
                {canEdit && manage && (
                  <span className="flex shrink-0 flex-col">
                    <button
                      type="button"
                      title="Move up the history"
                      aria-label="Move up"
                      disabled={i === 0}
                      onClick={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        void shift(i, -1)
                      }}
                      className="rounded p-0.5 text-text-tertiary hover:bg-white/10 hover:text-text-primary disabled:opacity-25"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title="Move down the history"
                      aria-label="Move down"
                      disabled={i === cuts.length - 1}
                      onClick={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        void shift(i, 1)
                      }}
                      className="rounded p-0.5 text-text-tertiary hover:bg-white/10 hover:text-text-primary disabled:opacity-25"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                  </span>
                )}
                {canEdit && manage && c.id !== current?.id && (
                  <button
                    type="button"
                    title="Take this import out of the history"
                    aria-label="Remove from history"
                    onClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      void remove(c)
                    }}
                    className="shrink-0 rounded p-1 text-text-tertiary hover:bg-white/10 hover:text-status-error"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )
          })}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** A banner on an older cut, read-only. */
/** A newer video was stacked without its AAF (fork): the tracker shows the
 *  newest cut that has one, and says so. */
export function NewerVideoBanner({ imp, action }: { imp: { newer_video_without_aaf?: boolean; version_number?: number; newest_version_number?: number } | null | undefined; action?: React.ReactNode }) {
  if (!imp?.newer_video_without_aaf) return null
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-2.5 text-sm text-sky-100 print:hidden">
      <History className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1">
        <b>v{imp.newest_version_number}</b> has no AAF yet. Showing <b>v{imp.version_number}</b>, the newest cut with an AAF, with its own picture. Import v{imp.newest_version_number}&apos;s AAF to make it current.
      </span>
      {action}
    </div>
  )
}

export function OlderCutBanner({ cut, currentHref, canEdit = false }: { cut: CutInfo; currentHref: string; canEdit?: boolean }) {
  const { keep, replace } = useKeepReview()
  const l = cutLabel(cut)
  const [picking, setPicking] = React.useState(false)
  const missing = !cut.version_id
  return (
    <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-200 print:hidden">
      <div className="flex flex-wrap items-center gap-2">
        <History className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1">
          Older cut: <b>{l.title}</b> <span className="text-amber-200/70">({l.detail})</span>. Read only. The shots, cues and timings are this cut&apos;s; statuses, notes and other details are as they are now.
        </span>
        {canEdit && !missing && !picking && (
          <button type="button" onClick={() => setPicking(true)} className="text-amber-100 underline-offset-2 hover:underline">
            Change video
          </button>
        )}
        {canEdit && cut.version_id && (
          // Import this cut's AAF again (fork): straight to its video in the
          // stack, for what newer imports read (effects, titles, the AAF kept).
          <ImportAafButton assetId={cut.asset_id} hasImport versionId={cut.version_id} label="Import this cut's AAF again" onDone={() => {}} />
        )}
        <Link href={keep(currentHref)} replace={replace} className="text-amber-100 underline-offset-2 hover:underline">
          Back to the current cut
        </Link>
      </div>
      {(missing || picking) && (
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-amber-500/20 pt-2 text-xs">
          {missing && (
            <span className="min-w-0 flex-1">
              This cut doesn&apos;t record which video in the stack it goes with, so it plays the newest one, and its
              picture sync may read wrong.{canEdit ? ' Pick the video that matches this AAF:' : ' An editor can pick the right video.'}
            </span>
          )}
          {canEdit && <VersionChoice cut={cut} onDone={() => setPicking(false)} onCancel={picking ? () => setPicking(false) : undefined} />}
        </div>
      )}
    </div>
  )
}

type StackVersion = { id: string; version_number: number; created_at: string; processing_status?: string; files?: { original_filename?: string | null }[] }

/** The videos in the cut's stack, to say which one an older import goes with. */
function VersionChoice({ cut, onDone, onCancel }: { cut: CutInfo; onDone: () => void; onCancel?: () => void }) {
  const { data } = useSWR<StackVersion[]>(`/assets/${cut.asset_id}/versions`, (k: string) => api.get<StackVersion[]>(k))
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const pick = async (id: string) => {
    if (!id || id === cut.version_id) return
    setBusy(true)
    setError(null)
    try {
      await api.put(`/edit-history/${cut.id}/version`, { version_id: id })
      await globalMutate((k) => typeof k === 'string' && k.includes('/edit-history'))
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save that")
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="inline-flex items-center gap-2">
      <select
        aria-label="Video for this cut"
        disabled={busy || !data}
        value={cut.version_id ?? ''}
        onChange={(e) => void pick(e.target.value)}
        className="rounded border border-amber-500/40 bg-bg-tertiary px-2 py-1 text-xs text-text-primary"
      >
        <option value="">{data ? 'Choose a version…' : 'Loading versions…'}</option>
        {(data ?? []).map((v) => {
          const f = v.files?.find((x) => x.original_filename)?.original_filename ?? ''
          const when = v.created_at ? new Date(v.created_at).toLocaleDateString() : ''
          // Not until its video is ready (fork): picture sync needs the file.
          const waiting = v.processing_status === 'uploading' || v.processing_status === 'processing'
          return (
            <option key={v.id} value={v.id} disabled={waiting}>
              {[`v${v.version_number}`, f, when, waiting ? '(still processing)' : ''].filter(Boolean).join(' · ')}
            </option>
          )
        })}
      </select>
      {busy && <span>Saving…</span>}
      {error && <span className="text-status-error">{error}</span>}
      {onCancel && !busy && (
        <button type="button" onClick={onCancel} className="hover:text-amber-100">
          Cancel
        </button>
      )}
    </span>
  )
}

const KIND: Record<ChangeKind, { label: string; className: string }> = {
  new: { label: 'New', className: 'bg-emerald-500/15 text-emerald-300' },
  longer: { label: 'Longer', className: 'bg-sky-500/15 text-sky-300' },
  shorter: { label: 'Shorter', className: 'bg-amber-500/15 text-amber-300' },
  're-edited': { label: 'Re-edited', className: 'bg-violet-500/15 text-violet-300' },
  same: { label: 'Same', className: 'bg-bg-tertiary text-text-secondary' },
}

/** What changed since the cut before: counts, and what's gone. */
/** Compare with… (fork): the version below in a stack by default, any
 *  other cut of the project, or nothing. */
export function ComparePicker({ projectId, compare, canEdit, compact = false }: { compact?: boolean; projectId: string; compare?: CompareInfo | null; canEdit: boolean }) {
  const cuts = useEditHistory(projectId)
  const [busy, setBusy] = React.useState(false)
  if (!compare) return null
  const others = (cuts ?? []).filter((c) => c.id !== compare.snapshot_id)
  const shown = compare.to ? others.find((c) => c.id === compare.to) : undefined
  const value = compare.mode === 'auto' ? '' : compare.mode === 'none' ? 'none' : compare.to ?? ''
  const label = (c: CutInfo) => {
    const l = cutLabel(c)
    return `${l.title} · ${l.detail}`
  }
  return (
    <div className={compact ? 'ff-compare-control' : 'mt-3 flex flex-wrap items-center gap-2 text-xs text-text-tertiary print:hidden'}>
      <span>{compact ? 'Compare' : 'Compared with'}</span>
      {canEdit ? (
        <select
          aria-label="Compare this cut with"
          title={shown ? label(shown) : 'Choose a comparison cut'}
          disabled={busy}
          value={value}
          onChange={async (e) => {
            setBusy(true)
            try {
              await api.put(`/edit-history/${compare.snapshot_id}/compare`, { to: e.target.value || null })
              await globalMutate(() => true)
            } finally {
              setBusy(false)
            }
          }}
          className="max-w-[28rem] rounded border border-border bg-bg-tertiary px-2 py-1 text-xs text-text-primary"
        >
          <option value="">
            {compact ? (compare.mode === 'auto' && shown ? 'Auto · ' + label(shown) : 'Auto · previous in stack') :
              compare.mode === 'auto' && shown ? `The version below in this stack: ${label(shown)}` : 'The version below in this stack (none here)'}
          </option>
          <option value="none">Nothing: don&apos;t compare</option>
          {others.map((c) => (
            <option key={c.id} value={c.id}>
              {label(c)}
            </option>
          ))}
        </select>
      ) : (
        <span className="truncate text-text-secondary" title={shown ? label(shown) : undefined}>{shown ? label(shown) : 'nothing'}</span>
      )}
    </div>
  )
}

export function ChangesSummary({
  changes,
  fps,
  noun,
  filter,
  onFilter,
  listHref,
}: {
  changes: CutChanges | null | undefined
  fps: number
  /** The picture change list for this cut. */
  listHref?: string
  /** ['shot', 'shots'] */
  noun: [string, string]
  filter: ChangeFilter
  onFilter: (f: ChangeFilter) => void
}) {
  const { keep, replace } = useKeepReview()
  const project=useRouteProjectId()
  const review=React.useMemo(()=>changes?changesForReview(changes):[],[changes])
  const [scope,setScope]=React.useState('changes')
  const [limit,setLimit]=React.useState(30)
  if (!changes) return null
  const visible=review.filter(r=>scope==='all'||(scope==='check'?r.pairing==='Check':r.status!=='same'||r.pairing==='Check'))
  const counts: Partial<Record<ChangeKind, number>> = { new: 0, longer: 0, shorter: 0, 're-edited': 0 }
  let unsure = 0
  for (const v of Object.values(changes.items)) {
    if (v.kind !== 'same') counts[v.kind] = (counts[v.kind] ?? 0) + 1
    if (v.unsure) unsure += 1
  }
  const total = (counts.new ?? 0) + (counts.longer ?? 0) + (counts.shorter ?? 0) + (counts['re-edited'] ?? 0)
  const l = cutLabel(changes.since)
  const n = (k: number) => `${k} ${k === 1 ? noun[0] : noun[1]}`
  return (
    <div className="mt-4 rounded-xl border border-border bg-bg-secondary/40 px-4 py-3 print:hidden">
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <details className="w-full text-xs">
          <summary className="cursor-pointer py-1 font-medium text-accent">Review carry-forward and export {noun[1]} · {unsure} to check</summary>
          <div className="flex flex-wrap items-center gap-2 py-2">
            <select aria-label="Turnover scope" className="rounded bg-bg-secondary p-1" value={scope} onChange={e=>{setScope(e.target.value);setLimit(30)}}>
              <option value="changes">Changes and uncertain</option><option value="check">Needs checking</option><option value="all">All available</option>
            </select>
            <button type="button" disabled={!visible.length} onClick={()=>downloadSheet(noun[1]+'-turnover',[
              ['Comparison',noun[0],'Previous frame','Current frame','Previous cue','Delta frames','Change','Pairing','FPS','Snapshot'],
              ...visible.map(r=>[l.title,r.name,r.previous,r.at,r.cue,r.delta,r.status,r.pairing,fps,changes.cut??''])
            ])}>Export {visible.length} TSV</button>
            {project&&visible.length>0&&<SessionList label="Queue review" project={project} items={visible.map(r=>({
              title:r.name,source:noun[0],detail: [l.title,r.status,r.pairing,(r.previous??'—')+' → '+(r.at??'—')+' frames'].join(' · ')
            }))}/>}
          </div>
          <p className="text-text-secondary">Previous → current record frame. Review only. Pairings stay unchanged.</p>
          <div className="max-h-56 overflow-auto">{visible.slice(0,limit).map((r,i)=><div key={i} className="flex justify-between gap-2 border-b border-border py-1">
            <span className="min-w-0 break-words">{r.name} · {r.status} {r.delta>0?'+':''}{r.delta}f</span>
            <span className="shrink-0 tabular-nums">{r.previous??'—'} → {r.at??'—'} · {r.pairing}</span>
          </div>)}{limit<visible.length&&<button type="button" onClick={()=>setLimit(limit+30)}>Show more</button>}</div>
        </details>
        <span className="mr-1 text-text-secondary">
          Since <span className="text-text-primary">{l.title}</span> <span className="text-text-tertiary">({l.detail})</span>:
        </span>
        {total === 0 && changes.removed.length === 0 && <span className="text-text-tertiary">no changes</span>}
        {total > 0 && (
          <button
            type="button"
            onClick={() => onFilter(filter === 'changed' ? null : 'changed')}
            className={cn('rounded-full px-2.5 py-0.5 text-xs', filter === 'changed' ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover')}
          >
            {n(total)} changed
          </button>
        )}
        {(Object.keys(counts) as ChangeKind[])
          .filter((k) => (counts[k] ?? 0) > 0)
          .map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => onFilter(filter === k ? null : k)}
              className={cn('rounded-full px-2.5 py-0.5 text-xs', KIND[k].className, filter === k && 'ring-1 ring-white/60')}
            >
              {counts[k]} {KIND[k].label.toLowerCase()}
            </button>
          ))}
        {unsure > 0 && (
          <button
            type="button"
            onClick={() => onFilter(filter === 'check' ? null : 'check')}
            title="Matched with a use in the cut before that fit about as well as another. Check them, and pair by hand if wrong."
            className={cn('rounded-full bg-bg-tertiary px-2.5 py-0.5 text-xs text-text-secondary', filter === 'check' && 'ring-1 ring-white/60')}
          >
            {unsure} to check
          </button>
        )}
        <span className="text-xs text-text-tertiary">· {changes.unchanged} the same</span>
        {listHref && (
          <Link href={keep(listHref)} replace={replace} className="ml-auto text-xs text-accent hover:underline">
            Picture change list →
          </Link>
        )}
      </div>
      {changes.removed.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-red-300">
            {n(changes.removed.length)} no longer in the cut
          </summary>
          <ul className="mt-1.5 grid gap-x-6 gap-y-0.5 sm:grid-cols-2">
            {changes.removed.map((r) => (
              <li key={`${r.name}@${r.record_in ?? ''}`} className="flex items-center gap-2 text-xs">
                {r.cue && <span className="font-mono text-text-tertiary">{r.cue}</span>}
                <span className="min-w-0 flex-1 truncate font-mono text-text-secondary line-through decoration-red-400/60" title={r.name}>
                  {r.name}
                </span>
                <span className="font-mono text-text-tertiary">{duration(r.frames, fps)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/** The change on one row. */
export function ChangeBadge({ change }: { change?: UseChange }) {
  if (!change) return null
  const k = KIND[change.kind]
  const text =
    change.kind === 'new' || change.kind === 're-edited' || change.kind === 'same'
      ? k.label
      : `${change.delta > 0 ? '+' : ''}${change.delta}f`
  const was = change.from_cue ? ` (it was ${change.from_cue})` : ''
  const what =
    change.kind === 'new'
      ? 'New since the cut before'
      : change.kind === 're-edited'
        ? `Cut differently inside, same length${was}`
        : change.kind === 'same'
          ? `No change${was}`
          : `${k.label} by ${Math.abs(change.delta)} frames than in the cut before${was}`
  const title = change.unsure ? `${what}. Another use fit about as well: worth a check.` : what
  return (
    <span className={cn('inline-block rounded-full px-1.5 py-px text-[10px] font-medium', k.className)} title={title}>
      {text}
      {change.unsure && '?'}
    </span>
  )
}

/** The change filter: a kind, any change, or the pairings to check. */
export type ChangeFilter = ChangeKind | 'changed' | 'check' | null

/** Does a row pass the change filter? */
export function passesChange(change: UseChange | undefined, filter: ChangeFilter) {
  if (!filter) return true
  if (!change) return false
  if (filter === 'check') return !!change.unsure
  if (filter === 'changed') return change.kind !== 'same'
  return change.kind === filter
}

/** Which old use a use came from (fork), for a name used more than once:
 *  matched on its own, or picked by hand. */
export function UsePairPicker({
  changes,
  name,
  recordIn,
  fps,
  onSaved,
}: {
  changes: CutChanges | null | undefined
  name: string
  recordIn: number
  fps: number
  onSaved: () => void
}) {
  const [busy, setBusy] = React.useState(false)
  const key = placeKey(name, recordIn)
  if (!changes?.cut || !changes.matched || !(key in changes.matched)) return null
  const olds = changes.olds?.[name] ?? []
  const now = changes.matched[key]
  const byHand = changes.hand?.includes(key)
  const label = (o: { cue?: string; frames: number }) => `${o.cue ?? 'Use'} · ${duration(o.frames, fps)}`
  const auto = now ? olds.find((o) => o.key === now) : null
  return (
    <select
      aria-label="Which use in the cut before this came from"
      title="Which use in the cut before this came from"
      disabled={busy}
      value={byHand ? (now ?? 'new') : ''}
      onChange={async (e) => {
        setBusy(true)
        try {
          await pairUse(changes.cut!, key, e.target.value || null)
          onSaved()
        } finally {
          setBusy(false)
        }
      }}
      className="max-w-[9rem] shrink-0 cursor-pointer rounded bg-transparent text-[10px] text-text-tertiary hover:text-text-secondary focus:outline-none"
    >
      <option value="">{byHand ? 'Match on its own' : `${auto ? `was ${label(auto)}` : 'new'} (auto)`}</option>
      {olds.map((o) => (
        <option key={o.key} value={o.key}>
          was {label(o)}
        </option>
      ))}
      <option value="new">new in this cut</option>
    </select>
  )
}

/** Local filters never change the project's comparison choice. */
export function TrackerFilters({ projectId, compare, canEdit, changes, noun, fps, listHref,
  filter, onFilter, reels, reel, onReel, children, active, reset }: React.ComponentProps<typeof ChangesSummary> & {
  projectId: string
  compare?: CompareInfo | null
  canEdit: boolean
  reels: number[]
  reel: number | 'all'
  onReel: (reel: number | 'all') => void
  children?: React.ReactNode
  active?: boolean
  reset?: () => void
}) {
  const [open, setOpen] = React.useState(false)
  const changed = changes ? Object.values(changes.items).filter(item => item.kind !== 'same').length : 0
  const selected = filter === 'changed' ? 'Changed' : filter === 'check' ? 'To check' : filter ? KIND[filter].label : null
  const filtered = active || filter !== null || reel !== 'all'
  return (
    <div className="ff-filter-strip print:hidden">
      <ComparePicker compact projectId={projectId} compare={compare} canEdit={canEdit} />
      {changes && (
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger asChild>
            <button type="button" data-filtered={filter ? '' : undefined} aria-label="Change filters"
              className="ff-filter-trigger" title={'Changes since ' + cutLabel(changes.since).title}>
              {selected ?? <>{changed} changed{changes.removed.length > 0 && ' · ' + changes.removed.length + ' removed'}</>}
              <ChevronDown size={13} />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="start" sideOffset={6} collisionPadding={10} aria-label="Changes since comparison cut"
              className="z-[90] max-h-[min(65vh,var(--radix-popover-content-available-height))] w-[min(34rem,94vw)] overflow-auto rounded-xl bg-bg-secondary shadow-xl [&>div]:mt-0">
              <ChangesSummary changes={changes} noun={noun} fps={fps} listHref={listHref} filter={filter}
                onFilter={next => { onFilter(next); setOpen(false) }} />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
      {(reels.length > 1 || reel !== 'all') && (
        <select aria-label="Filter by reel" value={reel} data-filtered={reel !== 'all' ? '' : undefined}
          onChange={e => onReel(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
          <option value="all">All reels</option>
          {reels.map(r => <option key={r} value={r}>Reel {r}</option>)}
        </select>
      )}
      {children}
      {filtered && <button type="button" className="ff-filter-clear" title="Keep comparison cut and clear list filters"
        onClick={() => { onReel('all'); onFilter(null); reset?.() }}>Clear filters</button>}
    </div>
  )
}
