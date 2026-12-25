'use client'

/**
 * The viewer's Cues tab (fork): this cut's music cues from its AAF, the one
 * playing highlighted; click one to go there. The full, editable sheet is
 * its own page. An older video in the stack shows its own cut's cues, view
 * only (fork).
 */
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { nearestSpan, useEntryCenter } from '@/hooks/use-entry-center'
import { AlertTriangle, ExternalLink, Music } from 'lucide-react'
import { api } from '@/lib/api'
import { usePanelCut } from '@/lib/panel-cut'
import { OlderVersionBar } from '@/components/editorial/older-version-bar'
import { useReviewStore } from '@/stores/review-store'
import { useReviewSourceBase } from '@/lib/use-display-time'
import { clockNote } from '@/lib/record-clock'
import { OpenWorkspaceButton, useReviewTools } from '@/components/review/tools-menu'
import { duration, frameToSeconds, recordClock, timecode, useCueSheet, type CueSheet } from '@/lib/cue-sheet'
import { frameDuration } from '@/lib/frame-rate'
import { ROW_CLASS, rowProps, usePanelNav } from '@/components/review/panel-nav'
import type { NavItem } from '@/lib/panel-nav'
import { ImportAafButton, TrackPicker } from '@/components/editorial/edit-import-controls'
import { cn } from '@/lib/utils'

export function CuePanel({
  assetId,
  projectId,
  canEdit,
  versionId,
  versionNumber,
  onShowVersion,
}: {
  assetId: string
  projectId: string
  canEdit: boolean
  /** The version loaded in the viewer (fork). */
  versionId?: string
  versionNumber?: number | null
  /** Put the viewer on this version (fork): Go to current. */
  onShowVersion?: (versionId: string) => void
}) {
  const { sheet: liveSheet, mutate, isLoading } = useCueSheet(assetId)
  // The picture side (rate, own timecode, sync, length): lib/record-clock.
  const tcBase = useReviewSourceBase()
  const reviewTools = useReviewTools()
  const seekTo = useReviewStore((s) => s.seekTo)
  const liveImp = liveSheet?.import ?? null
  // The cut that goes with the version in the viewer (fork).
  const which = usePanelCut(projectId, assetId, versionId, liveImp)
  const olderId = which.mode === 'older' ? which.cut.id : null
  const { data: olderSheet } = useSWR<CueSheet>(olderId ? `/edit-history/${olderId}/cues` : null, (k: string) => api.get<CueSheet>(k))
  const sheet = olderId ? olderSheet : liveSheet
  const imp = sheet?.import ?? null
  const older = which.mode === 'older' ? which.cut : null
  const toCurrent = liveImp?.version_id && onShowVersion ? () => onShowVersion(liveImp.version_id!) : undefined

  // ↑ / ↓ (fork): the cues shown, in time order, landing mid first frame.
  const listRef = React.useRef<HTMLUListElement>(null)
  // A frame of the picture, at its own rate (23.976 or true 24…).
  const frame = imp ? frameDuration(recordClock(imp, tcBase).rate) : frameDuration(null)
  const navItems = React.useMemo<NavItem[]>(() => {
    if (!sheet || !imp) return []
    return sheet.cues
      .filter((c) => !c.hidden)
      .map((c) => {
        const start = frameToSeconds(c.record_in, imp, tcBase)
        return { key: c.id, start, end: frameToSeconds(c.record_out, imp, tcBase), seek: start + frame / 2 }
      })
  }, [sheet, imp, tcBase, frame])
  const { mark, selected } = usePanelNav({ items: navItems, frame, listRef })
  useEntryCenter(listRef, versionId, list => {
    const i = nearestSpan(navItems, useReviewStore.getState().playheadTime, row => [row.start, row.end])
    const key = selected ?? navItems[i]?.key
    return key ? list.querySelector('[data-nav-key="' + CSS.escape(key) + '"]') : null
  })

  if ((isLoading && !liveSheet) || which.mode === 'loading' || (olderId && !olderSheet)) {
    return <p className="px-4 py-6 text-sm text-text-tertiary">Loading…</p>
  }

  // An older video with no AAF of its own, or a newer one stacked without
  // its AAF yet (fork): the cues would sit on the wrong frames.
  if (which.mode === 'none' || which.mode === 'newer') {
    const n = which.mode === 'newer' ? liveImp?.newest_version_number : versionNumber
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
        <Music className="h-6 w-6 text-text-tertiary" />
        <p className="text-sm text-text-secondary">No AAF for v{n ?? '?'}{which.mode === 'newer' ? ' yet' : ''}.</p>
        <p className="text-xs text-text-tertiary">
          {which.mode === 'newer'
            ? `Import its AAF to see its cues. Until then, the cue sheet is v${liveImp?.version_number}'s, the newest cut with an AAF.`
            : 'Import the AAF it was exported with to see its cues.'}
        </p>
        {canEdit && (
          <ImportAafButton
            assetId={assetId}
            hasImport
            versionId={which.mode === 'none' ? versionId : undefined}
            label={which.mode === 'none' ? `Import v${versionNumber ?? ''}'s AAF` : undefined}
            onDone={() => void mutate()}
          />
        )}
        {toCurrent && which.mode === 'none' && (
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
        <Music className="h-6 w-6 text-text-tertiary" />
        <p className="text-sm text-text-secondary">No cue sheet yet.</p>
        <p className="text-xs text-text-tertiary">
          Import the AAF exported from Avid for this cut, and its music tracks become a cue sheet. Locators named R1,
          R2… set the reels.
        </p>
        {canEdit && <ImportAafButton assetId={assetId} hasImport={false} onDone={(s) => void mutate(s, { revalidate: false })} />}
      </div>
    )
  }

  const fps = imp.fps || 24

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* What couldn't be established about the picture against the cut. */}
      {clockNote(recordClock(imp, tcBase), tcBase) && (
        <p data-testid="clock-note" className="px-4 pb-1 text-xs text-text-tertiary">{clockNote(recordClock(imp, tcBase), tcBase)}</p>
      )}
      <div className="flex flex-wrap items-center gap-2 px-4 pb-2">
        <p className="min-w-0 flex-1 truncate text-xs text-text-tertiary" title={imp.file_name}>
          {sheet!.cues.filter((c) => !c.hidden).length} cues · {imp.reels.length || 1} reel{imp.reels.length === 1 ? '' : 's'} · {imp.file_name}
        </p>
        {/* The full workspace at this frame, with Back to Review (fork);
            the plain link where the viewer's tools aren't there. */}
        {reviewTools ? (
          <OpenWorkspaceButton tool="cue-sheet" />
        ) : (
          <Link
            href={`/projects/${projectId}/assets/${assetId}/cue-sheet${older ? `?cut=${older.id}` : ''}`}
            className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
          >
            Full sheet <ExternalLink className="h-3 w-3" />
          </Link>
        )}
      </div>
      {older && <OlderVersionBar number={versionNumber ?? older.version_number} liveNumber={liveImp?.version_number} onCurrent={toCurrent} />}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
          {older ? (
            <ImportAafButton assetId={assetId} hasImport versionId={versionId} label="Import this cut's AAF again" onDone={() => void mutate()} />
          ) : (
            <>
              <ImportAafButton assetId={assetId} hasImport onDone={(s) => void mutate(s, { revalidate: false })} />
              <TrackPicker assetId={assetId} imp={imp} onDone={(s) => void mutate(s, { revalidate: false })} />
            </>
          )}
        </div>
      )}
      <ul ref={listRef} className="ff-dock-room min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {sheet!.cues.filter((c) => !c.hidden).map((c) => (
          <li key={c.id} data-nav-key={c.id}>
            <button
              type="button"
              onClick={() => {
                const t = frameToSeconds(c.record_in, imp, tcBase)
                mark(c.id, t)
                seekTo(t)
              }}
              // One row lit (fork): the cue picked, or else the one playing;
              // overlapping cues never light up together.
              {...rowProps(selected === c.id)}
              className={cn(ROW_CLASS, 'flex w-full items-start gap-3 rounded-lg px-2 py-2 text-left')}
            >
              <span className="w-12 shrink-0 font-mono text-xs text-text-tertiary">{c.cue_number}</span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 truncate text-sm text-text-primary">
                  {c.needs_review && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-status-warning" aria-label="Needs a real name" />}
                  <span className="truncate">{c.title || c.source_name}</span>
                </span>
                {c.composer && <span className="block truncate text-xs text-text-tertiary">{c.composer}</span>}
              </span>
              <span className="shrink-0 text-right font-mono text-[11px] leading-5 text-text-tertiary">
                {timecode(c.record_in, fps)}
                <br />
                {duration(c.record_out - c.record_in, fps)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
