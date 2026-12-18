'use client'

/**
 * The transcript as a tool of its own (fork): the cut on one side, its
 * transcript on the other, with everything the viewer's transcript tab does
 * (search, speakers, editing, scripts, captions). Clicking a line plays the
 * cut there; the line playing follows along.
 */
import { InfoTip } from '@/components/ui/info-tip'
import { ShareAsLink } from '@/components/editorial/share-as-link'
import * as React from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import useSWR from 'swr'
import { ArrowLeft, Share2 } from 'lucide-react'
import { ToolbarMenu } from '@/components/editorial/tracker-toolbar'
import { api } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { useReviewStore } from '@/stores/review-store'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import { CutBadge } from '@/components/editorial/cut-badge'
import { MarkPlayer, type MarkPlayerHandle } from '@/components/editorial/mark-player'
import { TranscriptPanel } from '@/components/review/transcript-panel'
import { formatTimecode } from '@/lib/utils'
import type { Asset } from '@/types'

type Member = { user_id: string; role: string }
type AssetInfo = { id: string; name: string; project_id: string; latest_version?: { id: string } | null }

export default function TranscriptPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const { user, isSuperAdmin } = useAuthStore()
  const { data: asset } = useSWR<AssetInfo>(`/assets/${assetId}`, (k: string) => api.get<AssetInfo>(k))
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const canEdit = role === 'owner' || role === 'editor'
  const versionId = useSearchParams().get('version') ?? asset?.latest_version?.id ?? null
  const player = React.useRef<MarkPlayerHandle>(null)

  // The transcript panel talks to the review store, as it does in the
  // viewer: it asks the store to seek, and reads the playhead from it.
  React.useEffect(() => {
    if (asset) useReviewStore.getState().setCurrentAsset(asset as unknown as Asset)
  }, [asset])
  React.useEffect(() => {
    let last = useReviewStore.getState().seekTarget?.id
    const off = useReviewStore.subscribe((s) => {
      const target = s.seekTarget
      if (!target || target.id === last) return
      last = target.id
      player.current?.seek(target.time + 0.01, !target.pause)
    })
    // Space plays and stops (fork), unless typing; ←/→ a frame.
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === ' ') {
        e.preventDefault()
        // A line just clicked keeps focus: Space mustn't press it again.
        if (el && el.tagName === 'BUTTON') el.blur()
        player.current?.toggle()
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        player.current?.step(e.key === 'ArrowLeft' ? -1 : 1)
      }
    }
    window.addEventListener('keydown', onKey)
    const id = window.setInterval(() => {
      const t = player.current?.time()
      if (t !== undefined) useReviewStore.getState().setPlayheadTime(t)
    }, 200)
    return () => {
      off()
      window.removeEventListener('keydown', onKey)
      window.clearInterval(id)
    }
  }, [])

  return (
    <div className="absolute inset-0 flex flex-col bg-bg-primary">
      <div className="mx-auto flex min-h-0 w-full max-w-[1700px] flex-1 flex-col px-3 py-4 sm:px-6 max-lg:overflow-y-auto">
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1">
          <Link href={`/projects/${projectId}/assets/${assetId}`} className="inline-flex items-center gap-1 text-xs text-text-tertiary hover:text-text-primary">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to the cut
          </Link>
          <h1 className="text-lg font-semibold text-text-primary">Transcript</h1>
          <CutBadge projectId={projectId} assetId={assetId} name={asset?.name} href={`/projects/${projectId}/assets/${assetId}`} />
          {canEdit && (
            <div className="ml-auto">
              <InfoTip label="About this tool">What&apos;s said in the cut, line by line, with speakers matched from the scripts you pick. Click a line to play it; ↑/↓ move between lines (Shift for a run); edit, delete or give a speaker to the lit lines from the bar above.</InfoTip>
              <ToolbarMenu label="Share & export" icon={<Share2 className="h-3.5 w-3.5" />}>
                <ShareAsLink projectId={projectId} assetId={assetId} cutName={asset?.name} tab="include_transcript" />
              </ToolbarMenu>
            </div>
          )}
        </div>
        <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
          <div className="min-w-0 lg:flex-1">
            <MarkPlayer
              ref={player}
              assetId={assetId}
              versionId={versionId ?? undefined}
              fps={24}
              tc={(t) => formatTimecode(t)}
              marks={{ in: null, out: null }}
              onMarks={() => {}}
              noMarks
              ranges={[]}
              picked={null}
              onPick={() => {}}
              maxHeight="max-h-[40vh] lg:max-h-[calc(100vh-12rem)]"
            />
          </div>
          <div className="flex min-h-[60dvh] flex-col overflow-hidden rounded-xl border border-border bg-bg-secondary lg:min-h-0 lg:w-[480px] lg:flex-none">
            {versionId ? (
              <TranscriptPanel key={versionId} assetId={assetId} versionId={versionId} canRequest={canEdit} keyboard />
            ) : (
              <p className="p-4 text-sm text-text-tertiary">Loading…</p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
