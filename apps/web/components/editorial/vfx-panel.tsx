'use client'

/**
 * The viewer's VFX tab (fork): the shots in this cut, from the AAF's label
 * track, with their status; the one on screen highlighted, click to go there.
 * The full, editable list is its own page. An older video in the stack
 * shows its own cut's shots, view only (fork).
 */
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { nearestSpan, useEntryCenter } from '@/hooks/use-entry-center'
import { ExternalLink, Sparkles } from 'lucide-react'
import { api } from '@/lib/api'
import { usePanelCut } from '@/lib/panel-cut'
import { OlderVersionBar } from '@/components/editorial/older-version-bar'
import { useReviewStore } from '@/stores/review-store'
import { useReviewSourceBase } from '@/lib/use-display-time'
import { clockNote } from '@/lib/record-clock'
import { OpenWorkspaceButton, useReviewTools } from '@/components/review/tools-menu'
import { frameToSeconds, recordClock, timecode } from '@/lib/cue-sheet'
import { frameDuration } from '@/lib/frame-rate'
import { shotSeconds, statusStyle, useVfx, type VfxList } from '@/lib/vfx'
import { ImportAafButton, TrackPicker } from '@/components/editorial/edit-import-controls'
import { VfxThumb } from '@/components/editorial/vfx-thumb'
import { ROW_CLASS, rowProps, usePanelNav } from '@/components/review/panel-nav'
import type { NavItem } from '@/lib/panel-nav'
import { cn } from '@/lib/utils'

export function VfxPanel({
  assetId,
  projectId,
  versionId,
  versionNumber,
  canEdit,
  onShowVersion,
}: {
  assetId: string
  projectId: string
  versionId: string | undefined
  /** The version loaded in the viewer (fork). */
  versionNumber?: number | null
  canEdit: boolean
  /** Put the viewer on this version (fork): Go to current. */
  onShowVersion?: (versionId: string) => void
}) {
  const { list: liveList, mutate, isLoading } = useVfx(assetId)
  // The picture side (rate, own timecode, sync, length): lib/record-clock.
  const tcBase = useReviewSourceBase()
  const reviewTools = useReviewTools()
  const seekTo = useReviewStore((s) => s.seekTo)
  const liveImp = liveList?.import ?? null
  // The cut that goes with the version in the viewer (fork).
  const which = usePanelCut(projectId, assetId, versionId, liveImp)
  const olderId = which.mode === 'older' ? which.cut.id : null
  const { data: olderList } = useSWR<VfxList>(olderId ? `/edit-history/${olderId}/vfx` : null, (k: string) => api.get<VfxList>(k))
  const list = olderId ? olderList : liveList
  const imp = list?.import ?? null
  const refresh = () => void mutate()
  const toCurrent = liveImp?.version_id && onShowVersion ? () => onShowVersion(liveImp.version_id!) : undefined

  // ↑ / ↓ (fork): the shots shown, in time order, landing where a click does.
  const listRef = React.useRef<HTMLUListElement>(null)
  // A frame of the picture, at its own rate (23.976 or true 24…).
  const frame = imp ? frameDuration(recordClock(imp, tcBase).rate) : frameDuration(null)
  const navItems = React.useMemo<NavItem[]>(() => {
    if (!list || !imp) return []
    const f = recordClock(imp, tcBase).rate
    return list.shots
      .filter((s) => !s.hidden)
      .map((s) => ({
        key: s.key,
        start: frameToSeconds(s.record_in, imp, tcBase),
        end: frameToSeconds(s.record_out, imp, tcBase),
        seek: shotSeconds(s.record_in, imp, tcBase) + (tcBase ? 0 : (imp.frame_offset ?? 0) / f),
      }))
  }, [list, imp, tcBase])
  const { mark, selected } = usePanelNav({ items: navItems, frame, listRef })
  useEntryCenter(listRef, versionId, list => {
    const i = nearestSpan(navItems, useReviewStore.getState().playheadTime, row => [row.start, row.end])
    const key = selected ?? navItems[i]?.key
    return key ? list.querySelector('[data-nav-key="' + CSS.escape(key) + '"]') : null
  })

  if ((isLoading && !liveList) || which.mode === 'loading' || (olderId && !olderList)) {
    return <p className="px-4 py-6 text-sm text-text-tertiary">Loading…</p>
  }

  // An older video with no AAF of its own (fork).
  if (which.mode === 'none') {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
        <Sparkles className="h-6 w-6 text-text-tertiary" />
        <p className="text-sm text-text-secondary">No AAF for v{versionNumber ?? '?'}.</p>
        <p className="text-xs text-text-tertiary">Import the AAF it was exported with to see its shots.</p>
        {canEdit && versionId && (
          <ImportAafButton assetId={assetId} hasImport versionId={versionId} label={`Import v${versionNumber ?? ''}'s AAF`} onDone={refresh} />
        )}
        {toCurrent && (
          <button type="button" onClick={toCurrent} className="text-xs text-accent hover:underline">
            Go to current (v{liveImp?.version_number})
          </button>
        )}
      </div>
    )
  }

  if (!imp) {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
        <Sparkles className="h-6 w-6 text-text-tertiary" />
        <p className="text-sm text-text-secondary">No VFX list yet.</p>
        <p className="text-xs text-text-tertiary">
          Import the AAF for this cut. Each SubCap on your VFX label track becomes a shot, named by its text.
        </p>
        {canEdit && <ImportAafButton assetId={assetId} hasImport={false} onDone={refresh} />}
      </div>
    )
  }

  // The shots are placed on the AAF's own video (fork): on a newer video
  // stacked without its AAF, they'd point at the wrong frames.
  if (which.mode === 'newer') {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
        <Sparkles className="h-6 w-6 text-text-tertiary" />
        <p className="text-sm text-text-secondary">v{imp.newest_version_number} has no AAF yet.</p>
        <p className="text-xs text-text-tertiary">
          Import its AAF to see its shots. Until then, the VFX tracker shows v{imp.version_number}, the newest cut with an AAF.
        </p>
        {canEdit && <ImportAafButton assetId={assetId} hasImport onDone={refresh} />}
      </div>
    )
  }
  const older = which.mode === 'older' ? which.cut : null

  const fps = imp.fps || 24
  const shots = list!.shots.filter((s) => !s.hidden)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* What couldn't be established about the picture against the cut. */}
      {clockNote(recordClock(imp, tcBase), tcBase) && (
        <p data-testid="clock-note" className="px-4 pb-1 text-xs text-text-tertiary">{clockNote(recordClock(imp, tcBase), tcBase)}</p>
      )}
      <div className="flex flex-wrap items-center gap-2 px-4 pb-2">
        <p className="min-w-0 flex-1 truncate text-xs text-text-tertiary">
          {shots.length} shot{shots.length === 1 ? '' : 's'} · {imp.file_name}
        </p>
        {/* The full workspace at this frame, with Back to Review (fork);
            the plain link where the viewer's tools aren't there. */}
        {reviewTools ? (
          <OpenWorkspaceButton tool="vfx" />
        ) : (
          <Link
            href={`/projects/${projectId}/assets/${assetId}/vfx${older ? `?cut=${older.id}` : ''}`}
            className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
          >
            Full list <ExternalLink className="h-3 w-3" />
          </Link>
        )}
      </div>
      {older && <OlderVersionBar number={versionNumber ?? older.version_number} liveNumber={liveImp?.version_number} onCurrent={toCurrent} />}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
          {older ? (
            <ImportAafButton assetId={assetId} hasImport versionId={versionId} label="Import this cut's AAF again" onDone={refresh} />
          ) : (
            <>
              <ImportAafButton assetId={assetId} hasImport onDone={refresh} />
              <TrackPicker assetId={assetId} imp={imp} onDone={refresh} />
            </>
          )}
        </div>
      )}
      {shots.length === 0 && (
        <p className="px-4 text-xs text-text-tertiary">
          No labels on the chosen track. Pick your VFX label track under Tracks.
        </p>
      )}
      <ul ref={listRef} className="ff-dock-room min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {shots.map((s) => {
          const a = frameToSeconds(s.record_in, imp, tcBase)
          // With the timecode read, its base carries the sync already.
          const go = shotSeconds(s.record_in, imp, tcBase) + (tcBase ? 0 : (imp.frame_offset ?? 0) / fps)
          const b = frameToSeconds(s.record_out, imp, tcBase)
          const st = statusStyle(s.status)
          return (
            <li key={s.key} data-nav-key={s.key}>
              <button
                type="button"
                onClick={() => {
                  mark(s.key, go)
                  seekTo(go)
                }}
                // One row lit (fork): the shot picked, or else the one playing.
                {...rowProps(selected === s.key)}
                className={cn(ROW_CLASS, 'flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left')}
              >
                <VfxThumb assetId={assetId} versionId={versionId} seconds={Math.min(b, a + 0.5)} className="h-9 w-16 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[13px] text-text-primary">{s.shot_id}</span>
                  <span className="block truncate text-xs text-text-tertiary">
                    {s.description || `${timecode(s.record_in, fps)} · ${s.record_out - s.record_in}f`}
                  </span>
                </span>
                <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px]', st.className)}>{st.label}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
