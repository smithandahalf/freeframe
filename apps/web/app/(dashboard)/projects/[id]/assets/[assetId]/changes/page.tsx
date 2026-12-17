'use client'

/**
 * The picture change list (fork): what's seen in this cut against an earlier
 * one, event by event, with the VFX shots and music cues each change touches.
 * Stacked tracks are flattened to the topmost clip, as the picture plays.
 */
import * as React from 'react'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import Link from 'next/link'
import { AvidMarkersButton } from '@/components/editorial/avid-markers-button'
import useSWR from 'swr'
import { AlertTriangle, ArrowLeft, ArrowRight, Download, Layers, Share2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { timecode } from '@/lib/cue-sheet'
import { cutLabel, type CutInfo } from '@/lib/edit-history'
import { DIFF_KIND, diffCsv, eventName, srcText, trimText, type CutDiff, type DiffChange, type DiffKind } from '@/lib/cut-diff'
import { cn } from '@/lib/utils'
import { MenuAction, ToolbarMenu } from '@/components/editorial/tracker-toolbar'
import { reorderProps, useColumnOrder } from '@/lib/table-columns'
import { ChangeMap } from '@/components/editorial/change-map'
import { TwinPlayer, type TwinHandle, type TwinSide } from '@/components/editorial/twin-player'

type Filter = DiffKind | 'vfx' | 'music' | 'overlay' | 'picture' | null

export default function ChangesPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const [against, setAgainst] = React.useState<string>('')
  const [to, setTo] = React.useState<string>('')
  const [filter, setFilter] = React.useState<Filter>(null)
  const q = new URLSearchParams()
  if (against) q.set('against', against)
  if (to) q.set('to', to)
  const key = `/assets/${assetId}/cut-diff${q.toString() ? `?${q}` : ''}`
  const { data, error, isLoading } = useSWR<CutDiff>(key, (k: string) => api.get<CutDiff>(k), { revalidateOnFocus: false })
  const { data: cuts } = useSWR<CutInfo[]>(`/projects/${projectId}/edit-history`, (k: string) => api.get<CutInfo[]>(k))

  // Columns in the order they were dragged into (fork).
  const CHANGE_COLS = ['change', 'new', 'clip', 'was', 'trim', 'shift', 'vfx', 'music']
  const colOrder = useColumnOrder('ff:changes-columns')
  const cols = colOrder.ordered(CHANGE_COLS)
  const colDrag = (k: string) => reorderProps(k, (from, to, side) => colOrder.move(CHANGE_COLS, from, to, side))
  const changes = Array.isArray(data?.changes) ? data!.changes : []
  // Both cuts side by side (fork): a change shows in each, playing together.
  const twin = React.useRef<TwinHandle>(null)
  const [playingAt, setPlayingAt] = React.useState<number | null>(null)
  // Where each player is, for the change map (fork).
  const [heads, setHeads] = React.useState<{ old: number | null; new: number | null }>({ old: null, new: null })
  const side = (c: CutDiff['from']): TwinSide => ({
    assetId: c.asset_id, versionId: c.version_id, label: cutLabel(c).title,
    fps: c.fps || 24, startFrame: c.start_frame || 0, frameOffset: c.frame_offset ?? 0,
  })
  const show = (c: DiffChange, n: number, start = true) => {
    setPlayingAt(n)
    const newRec = c.new?.rec_in ?? c.at
    const oldRec = c.old?.rec_in ?? c.at - (c.shift || 0)
    // What changed, in each cut (fork): the event's own stretch where it is
    // in that cut, else the place it was added or taken out.
    twin.current?.go(oldRec, newRec, start, {
      old: c.old ? { in: c.old.rec_in, out: c.old.rec_out } : { in: oldRec, out: oldRec },
      new: c.new ? { in: c.new.rec_in, out: c.new.rec_out } : { in: newRec, out: newRec },
    })
    requestAnimationFrame(() => document.querySelector(`[data-change-row="${n}"]`)?.scrollIntoView({ block: 'nearest' }))
  }
  const shown = changes.filter((c) =>
    !filter ? true : filter === 'vfx' ? c.vfx.length > 0 : filter === 'music' ? c.music.length > 0 : filter === 'overlay' ? !!c.overlay : filter === 'picture' ? !c.overlay : c.kind === filter,
  )
  // ↑/↓ from change to change, as in the sync checker (fork); it lands paused
  // on the change, ready to step or play.
  const moveRef = React.useRef<(by: number) => void>(() => {})
  React.useEffect(() => {
    moveRef.current = (by: number) => {
      if (!shown.length) return
      const i = shown.findIndex((c) => changes.indexOf(c) + 1 === playingAt)
      const j = i < 0 ? (by > 0 ? 0 : shown.length - 1) : Math.max(0, Math.min(shown.length - 1, i + by))
      show(shown[j], changes.indexOf(shown[j]) + 1, false)
    }
  })
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        moveRef.current(e.key === 'ArrowDown' ? 1 : -1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const vfxTouched = new Set(changes.flatMap((c) => c.vfx))
  const musicTouched = new Set(changes.flatMap((c) => c.music))

  const download = () => {
    if (!data) return
    const blob = new Blob([diffCsv(data)], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `Change list ${cutLabel(data.from).title} to ${cutLabel(data.to).title}.csv`.replace(/[^\w .-]+/g, ' ')
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const cutOptions = (cuts ?? []).map((c) => (
    <option key={c.id} value={c.id}>
      {cutLabel(c).title} · {cutLabel(c).detail}
    </option>
  ))

  return (
    <div className="absolute inset-0 overflow-y-auto bg-bg-primary">
      <div className="mx-auto w-full max-w-[1600px] px-3 py-3 sm:px-6 sm:py-5">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Link href={`/projects/${projectId}/assets/${assetId}/vfx`} className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
            <ArrowLeft className="h-4 w-4" /> VFX tracker
          </Link>
          <Link href={`/projects/${projectId}/assets/${assetId}/cue-sheet`} className="text-sm text-text-secondary hover:text-text-primary">
            Music cue sheet
          </Link>
          <div className="flex-1" />
          <ToolbarMenu label="Share & export" icon={<Share2 className="h-3.5 w-3.5" />}>
            {data && changes.length > 0 && <MenuAction icon={<Download className="h-4 w-4" />} onClick={download}>CSV change list</MenuAction>}
            <AvidMarkersButton assetId={assetId} />
          </ToolbarMenu>
        </div>

        <h1 className="text-lg font-semibold text-text-primary">Picture changes</h1>
        <p className="mt-0.5 max-w-3xl text-sm text-text-tertiary">
          What&apos;s seen in each cut, event by event: on stacked video tracks only the top clip counts, the way it plays, and a
          clip covered by a cutaway still counts as one shot. VFX IDs and other SubCaps aren&apos;t picture, and titles, keyed
          graphics and PIPs are listed as overlays, so they don&apos;t hide the shot under them.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          <select
            aria-label="Earlier cut"
            value={against || data?.from?.id || ''}
            onChange={(e) => setAgainst(e.target.value)}
            className="max-w-[22rem] rounded-md border border-border bg-bg-tertiary px-2 py-1.5 text-sm text-text-primary"
          >
            {!cuts && data?.from && <option value={data.from.id}>{cutLabel(data.from).title}</option>}
            {cutOptions}
          </select>
          <ArrowRight className="h-4 w-4 text-text-tertiary" />
          <select
            aria-label="Later cut"
            value={to || data?.to?.id || ''}
            onChange={(e) => setTo(e.target.value)}
            className="max-w-[22rem] rounded-md border border-border bg-bg-tertiary px-2 py-1.5 text-sm text-text-primary"
          >
            {!cuts && data?.to && <option value={data.to.id}>{cutLabel(data.to).title}</option>}
            {cutOptions}
          </select>
        </div>

        {isLoading && <p className="mt-6 text-sm text-text-tertiary">Comparing…</p>}
        {error && <p className="mt-6 text-sm text-status-error">{error instanceof ApiError ? error.detail : "Couldn't compare the cuts"}</p>}
        {data && data.missing.length > 0 && (
          <div className="mt-6 flex max-w-2xl gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {data.missing.map((w) => cutLabel(w === 'from' ? data.from : data.to).title).join(' and ')}{' '}
              {data.missing.length === 1 ? 'has' : 'have'} no picture tracks on record: import that cut&apos;s AAF again (with its
              video tracks) to compare it.
            </span>
          </div>
        )}

        {data && data.missing.length === 0 && (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-1.5">
              <Chip on={filter === null} onClick={() => setFilter(null)}>
                All {changes.length}
              </Chip>
              {(Object.keys(DIFF_KIND) as DiffKind[])
                .filter((k) => data.counts[k])
                .map((k) => (
                  <Chip key={k} on={filter === k} className={DIFF_KIND[k].className} onClick={() => setFilter(filter === k ? null : k)}>
                    {data.counts[k]} {DIFF_KIND[k].label.toLowerCase()}
                  </Chip>
                ))}
              {(data.counts.overlay ?? 0) > 0 && (
                <>
                  <Chip on={filter === 'picture'} onClick={() => setFilter(filter === 'picture' ? null : 'picture')}>
                    Picture only
                  </Chip>
                  <Chip on={filter === 'overlay'} onClick={() => setFilter(filter === 'overlay' ? null : 'overlay')}>
                    {data.counts.overlay} overlay{data.counts.overlay === 1 ? '' : 's'}
                  </Chip>
                </>
              )}
              {vfxTouched.size > 0 && (
                <Chip on={filter === 'vfx'} onClick={() => setFilter(filter === 'vfx' ? null : 'vfx')}>
                  {vfxTouched.size} VFX shot{vfxTouched.size === 1 ? '' : 's'} touched
                </Chip>
              )}
              {musicTouched.size > 0 && (
                <Chip on={filter === 'music'} onClick={() => setFilter(filter === 'music' ? null : 'music')}>
                  {musicTouched.size} music cue{musicTouched.size === 1 ? '' : 's'} touched
                </Chip>
              )}
              <span className="text-xs text-text-tertiary">· {data.counts.unchanged ?? 0} events the same</span>
            </div>

            {data.from && data.to && (
              <div className="sticky top-0 z-10 mt-3 bg-bg-primary pb-2 pt-1">
                <TwinPlayer
                  key={`${data.from.id}-${data.to.id}`}
                  ref={twin}
                  from={{ ...side(data.from), shots: data.map?.old.shots }}
                  to={{ ...side(data.to), shots: data.map?.new.shots }}
                  marks={{
                    old: shown.map((c) => c.old?.rec_in ?? c.at - (c.shift || 0)),
                    new: shown.map((c) => c.new?.rec_in ?? c.at),
                  }}
                  onRecs={(s, rec) => setHeads((h) => (h[s] === rec ? h : { ...h, [s]: rec }))}
                />
                <ChangeMap
                  data={data}
                  shown={shown}
                  picked={playingAt ? changes[playingAt - 1] ?? null : null}
                  onPick={(c) => {
                    const n = changes.indexOf(c) + 1
                    show(c, n)
                    document.querySelector(`[data-change-row="${n}"]`)?.scrollIntoView({ block: 'nearest' })
                  }}
                  heads={heads}
                  onScrub={(o, n) => twin.current?.scrub(o, n)}
                />
              </div>
            )}

            {changes.length === 0 ? (
              <p className="mt-6 text-sm text-text-tertiary">The picture is the same in both cuts.</p>
            ) : (
              <div className="mt-3 overflow-x-auto rounded-lg border border-border">
                <table className="w-full min-w-[900px] text-sm">
                  <thead className="bg-bg-secondary text-left text-[11px] uppercase tracking-wide text-text-tertiary">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      {cols.map((k) => ({
                        change: <th key="change" {...colDrag('change')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Change</th>,
                        new: <th key="new" {...colDrag('new')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">New cut</th>,
                        clip: <th key="clip" {...colDrag('clip')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Clip</th>,
                        was: <th key="was" {...colDrag('was')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Was</th>,
                        trim: <th key="trim" {...colDrag('trim')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Trim</th>,
                        shift: <th key="shift" {...colDrag('shift')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Shift</th>,
                        vfx: <th key="vfx" {...colDrag('vfx')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">VFX</th>,
                        music: <th key="music" {...colDrag('music')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Music</th>,
                      } as Record<string, React.ReactNode>)[k])}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((c) => (
                      <Row
                        key={`${c.kind}${c.at}${eventName(c.new)}${eventName(c.old)}`}
                        n={changes.indexOf(c) + 1}
                        c={c}
                        d={data}
                        on={playingAt === changes.indexOf(c) + 1}
                        onShow={() => show(c, changes.indexOf(c) + 1)}
                        cols={cols}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function Chip({ on, onClick, className, children }: { on: boolean; onClick: () => void; className?: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn('rounded-full px-2.5 py-0.5 text-xs', className ?? 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover', on && 'ring-1 ring-white/60')}
    >
      {children}
    </button>
  )
}

/** A replaced change in plain words (fork): what the same place in the cut
 *  shows now instead. */
function replacedSays(c: DiffChange): string {
  const o = c.old
  const n = c.new
  if (!o || !n) return ''
  const same = eventName(o).toLowerCase() === eventName(n).toLowerCase()
  const len = n.rec_out - n.rec_in
  const frames = `${len} frame${len === 1 ? '' : 's'}`
  if (same && o.src_in !== null && n.src_in !== null) {
    const by = n.src_in - o.src_in
    const fps = n.src_fps || 24
    const amount = Math.abs(by) >= fps ? `${(Math.abs(by) / fps).toFixed(1)} s` : `${Math.abs(by)} frame${Math.abs(by) === 1 ? '' : 's'}`
    return `Same clip, a different part of it: ${amount} ${by > 0 ? 'later' : 'earlier'} in the source (${frames} here).`
  }
  if (same) return `Same clip name, but its source doesn't line up with before (${frames} here).`
  return `A different shot in the same place (${frames} here).`
}

function Row({ n, c, d, on, onShow, cols }: { n: number; c: DiffChange; d: CutDiff; on: boolean; onShow: () => void; cols: string[] }) {
  const k = DIFF_KIND[c.kind]
  const tc = (f: number, fps: number) => timecode(f, fps)
  return (
    <tr
      data-change-row={n}
      onClick={onShow}
      title="Show this change in both cuts"
      className={cn('cursor-pointer border-t border-border align-top hover:bg-white/[0.03]', on && 'bg-accent-muted')}
    >
      <td className="px-3 py-2 text-text-tertiary">{n}</td>
      {cols.map((col) => ({
        change: (
          <td key="change" className="px-3 py-2">
          <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', k.className)}>{k.label}</span>
          {c.overlay && <div className="mt-1 text-[11px] text-text-tertiary">overlay</div>}
          {c.over && <div className="mt-1 text-[11px] text-text-tertiary">over {c.over}</div>}
        </td>
        ),
        new: (
          <td key="new" className="px-3 py-2 font-mono text-xs text-text-secondary">
          {c.new ? (
            <>
              {tc(c.new.rec_in, d.to.fps)}
              <div className="text-text-tertiary">{tc(c.new.rec_out, d.to.fps)}</div>
            </>
          ) : (
            <span className="text-text-tertiary">at {tc(c.at, d.to.fps)}</span>
          )}
        </td>
        ),
        clip: (
          <td key="clip" className="px-3 py-2">
          {c.new ? (
            <>
              <div className="max-w-[18rem] truncate text-text-primary" title={eventName(c.new)}>
                {eventName(c.new)}
              </div>
              <div className="font-mono text-[11px] text-text-tertiary">
                {srcText(c.new)}
                {c.new.tape ? ` · ${c.new.tape}` : ''}
                {c.new.track ? ` · ${c.new.track}` : ''}
              </div>
              {c.overlay && (
                <div className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-sky-300" title={c.new.effects.join(', ')}>
                  <Layers className="h-3 w-3" /> Over the picture ({c.new.effects[0] ?? 'see-through'})
                </div>
              )}
            </>
          ) : (
            <span className="text-text-tertiary">—</span>
          )}
        </td>
        ),
        was: (
          <td key="was" className="px-3 py-2">
          {c.old ? (
            <>
              <div className={cn('max-w-[16rem] truncate', c.kind === 'removed' || c.kind === 'replaced' ? 'text-text-secondary line-through decoration-red-400/60' : 'text-text-secondary')} title={eventName(c.old)}>
                {eventName(c.old)}
              </div>
              <div className="font-mono text-[11px] text-text-tertiary">
                {tc(c.old.rec_in, d.from.fps)}–{tc(c.old.rec_out, d.from.fps)}
              </div>
              {/* What it used to show (fork): its source timecode and track, as the Clip column has. */}
              <div className="font-mono text-[11px] text-text-tertiary">
                {srcText(c.old)}
                {c.old.track ? ` · ${c.old.track}` : ''}
              </div>
              {c.kind === 'replaced' && c.new && <div className="mt-0.5 text-[11px] text-amber-200">{replacedSays(c)}</div>}
            </>
          ) : (
            <span className="text-text-tertiary">—</span>
          )}
        </td>
        ),
        trim: (
          <td key="trim" className="whitespace-nowrap px-3 py-2 font-mono text-xs text-text-secondary">{trimText(c)}</td>
        ),
        shift: (
          <td key="shift" className="whitespace-nowrap px-3 py-2 font-mono text-xs text-text-tertiary">{c.shift ? `${c.shift > 0 ? '+' : ''}${c.shift}` : ''}</td>
        ),
        vfx: (
          <td key="vfx" className="px-3 py-2 font-mono text-xs text-accent">{c.vfx.join(' ')}</td>
        ),
        music: (
          <td key="music" className="px-3 py-2 font-mono text-xs text-text-secondary">{c.music.join(' ')}</td>
        ),
      } as Record<string, React.ReactNode>)[col])}
    </tr>
  )
}
