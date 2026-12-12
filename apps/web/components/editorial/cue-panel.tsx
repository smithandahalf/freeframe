'use client'

/**
 * The viewer's Cues tab (fork): this cut's music cues from its AAF, the one
 * playing highlighted; click one to go there. The full, editable sheet is
 * its own page.
 */
import * as React from 'react'
import Link from 'next/link'
import { AlertTriangle, ExternalLink, Music } from 'lucide-react'
import { useReviewStore } from '@/stores/review-store'
import { duration, frameToSeconds, timecode, useCueSheet } from '@/lib/cue-sheet'
import { ImportAafButton, TrackPicker } from '@/components/editorial/edit-import-controls'
import { cn } from '@/lib/utils'

export function CuePanel({
  assetId,
  projectId,
  canEdit,
}: {
  assetId: string
  projectId: string
  canEdit: boolean
}) {
  const { sheet, mutate, isLoading } = useCueSheet(assetId)
  const tcBase = useReviewStore((s) => s.tcBase)
  const playheadTime = useReviewStore((s) => s.playheadTime)
  const seekTo = useReviewStore((s) => s.seekTo)
  const imp = sheet?.import ?? null

  if (isLoading && !sheet) return <p className="px-4 py-6 text-sm text-text-tertiary">Loading…</p>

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
  const playing = sheet!.cues.filter((c) => {
    const a = frameToSeconds(c.record_in, imp, tcBase)
    const b = frameToSeconds(c.record_out, imp, tcBase)
    return playheadTime >= a && playheadTime < b
  })
  const playingIds = new Set(playing.map((c) => c.id))

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 px-4 pb-2">
        <p className="min-w-0 flex-1 truncate text-xs text-text-tertiary" title={imp.file_name}>
          {sheet!.cues.filter((c) => !c.hidden).length} cues · {imp.reels.length || 1} reel{imp.reels.length === 1 ? '' : 's'} · {imp.file_name}
        </p>
        <Link
          href={`/projects/${projectId}/assets/${assetId}/cue-sheet`}
          className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
        >
          Full sheet <ExternalLink className="h-3 w-3" />
        </Link>
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
          <ImportAafButton assetId={assetId} hasImport onDone={(s) => void mutate(s, { revalidate: false })} />
          <TrackPicker assetId={assetId} imp={imp} onDone={(s) => void mutate(s, { revalidate: false })} />
        </div>
      )}
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {sheet!.cues.filter((c) => !c.hidden).map((c) => (
          <li key={c.id}>
            <button
              type="button"
              onClick={() => seekTo(frameToSeconds(c.record_in, imp, tcBase))}
              className={cn(
                'flex w-full items-start gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-white/5',
                playingIds.has(c.id) && 'bg-accent/15 hover:bg-accent/20',
              )}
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
