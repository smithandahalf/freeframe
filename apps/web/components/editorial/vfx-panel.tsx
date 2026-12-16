'use client'

/**
 * The viewer's VFX tab (fork): the shots in this cut, from the AAF's label
 * track, with their status; the one on screen highlighted, click to go there.
 * The full, editable list is its own page.
 */
import * as React from 'react'
import Link from 'next/link'
import { ExternalLink, Sparkles } from 'lucide-react'
import { useReviewStore } from '@/stores/review-store'
import { frameToSeconds, timecode } from '@/lib/cue-sheet'
import { shotSeconds, statusStyle, useVfx } from '@/lib/vfx'
import { ImportAafButton, TrackPicker } from '@/components/editorial/edit-import-controls'
import { VfxThumb } from '@/components/editorial/vfx-thumb'
import { cn } from '@/lib/utils'

export function VfxPanel({
  assetId,
  projectId,
  versionId,
  canEdit,
}: {
  assetId: string
  projectId: string
  versionId: string | undefined
  canEdit: boolean
}) {
  const { list, mutate, isLoading } = useVfx(assetId)
  const tcBase = useReviewStore((s) => s.tcBase)
  const playheadTime = useReviewStore((s) => s.playheadTime)
  const seekTo = useReviewStore((s) => s.seekTo)
  const imp = list?.import ?? null
  const refresh = () => void mutate()

  if (isLoading && !list) return <p className="px-4 py-6 text-sm text-text-tertiary">Loading…</p>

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
  if (imp.version_id && versionId && versionId !== imp.version_id) {
    const newer = imp.newer_video_without_aaf && versionId === imp.newest_version_id
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
        <Sparkles className="h-6 w-6 text-text-tertiary" />
        <p className="text-sm text-text-secondary">
          {newer ? `v${imp.newest_version_number} has no AAF yet.` : `The VFX list goes with v${imp.version_number}.`}
        </p>
        <p className="text-xs text-text-tertiary">
          {newer
            ? `Import its AAF to see its shots. Until then, the VFX tracker shows v${imp.version_number}, the newest cut with an AAF.`
            : `Switch to v${imp.version_number} to see its shots on its picture.`}
        </p>
        {newer && canEdit && <ImportAafButton assetId={assetId} hasImport onDone={refresh} />}
      </div>
    )
  }

  const fps = imp.fps || 24
  const shots = list!.shots.filter((s) => !s.hidden)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 px-4 pb-2">
        <p className="min-w-0 flex-1 truncate text-xs text-text-tertiary">
          {shots.length} shot{shots.length === 1 ? '' : 's'} · {imp.file_name}
        </p>
        <Link
          href={`/projects/${projectId}/assets/${assetId}/vfx`}
          className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
        >
          Full list <ExternalLink className="h-3 w-3" />
        </Link>
        <Link
          href={`/projects/${projectId}/assets/${assetId}/sync`}
          className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
        >
          Picture sync
        </Link>
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
          <ImportAafButton assetId={assetId} hasImport onDone={refresh} />
          <TrackPicker assetId={assetId} imp={imp} onDone={refresh} />
        </div>
      )}
      {shots.length === 0 && (
        <p className="px-4 text-xs text-text-tertiary">
          No labels on the chosen track. Pick your VFX label track under Tracks.
        </p>
      )}
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {shots.map((s) => {
          const a = frameToSeconds(s.record_in, imp, tcBase)
          // With the timecode read, its base carries the sync already.
          const go = shotSeconds(s.record_in, imp, tcBase) + (tcBase ? 0 : (imp.frame_offset ?? 0) / fps)
          const b = frameToSeconds(s.record_out, imp, tcBase)
          const on = playheadTime >= a && playheadTime < b
          const st = statusStyle(s.status)
          return (
            <li key={s.key}>
              <button
                type="button"
                onClick={() => seekTo(go)}
                className={cn(
                  'flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-white/5',
                  on && 'bg-accent/15 hover:bg-accent/20',
                )}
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
