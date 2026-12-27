'use client'

/**
 * The transcript as a tool of its own (fork): the cut on one side, its
 * transcript on the other, with everything the viewer's transcript tab does
 * (search, speakers, editing, scripts, captions). Clicking a line plays the
 * cut there; the line playing follows along.
 */
import { auditionRange } from '@/lib/character-directory'
import { clearSectionStop, playSection } from '@/lib/play-section'
import { usePictureRate } from '@/lib/vfx'
import { formatTimecode } from '@/lib/utils'
import { InfoTip } from '@/components/ui/info-tip'
import { ShareAsLink } from '@/components/editorial/share-as-link'
import * as React from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useKeepReview } from '@/components/editorial/keep-review'
import useSWR from 'swr'
import { segmentAt, transcriptKey, type Transcript } from '@/lib/transcripts'
import { Share2 } from 'lucide-react'
import { ToolbarMenu } from '@/components/editorial/tracker-toolbar'
import { api } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { useReviewStore } from '@/stores/review-store'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import { CutBadge } from '@/components/editorial/cut-badge'
import { CutPicker, useLiveCutRedirect } from '@/components/editorial/cut-history'
import { cutLabel, useEditHistory } from '@/lib/edit-history'
import { WorkspaceDivider, WorkspacePlayer as MarkPlayer } from '@/components/editorial/workspace-player'
import { type MarkPlayerHandle } from '@/components/editorial/mark-player'
import { SamplePlayer } from '@/components/review/sample-media'
import { TranscriptPanel } from '@/components/review/transcript-panel'
import { useToolKeys } from '@/hooks/use-tool-keys'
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
  // An older cut (fork, ?cut= from Cut history): its own video's transcript.
  // A transcript belongs to its video, so it's that video's, editable.
  const search = useSearchParams()
  const { keep: keepRev, replace: revReplace } = useKeepReview()
  const cutId = search.get('cut')
  useLiveCutRedirect(projectId, cutId, 'transcript')
  const cuts = useEditHistory(projectId)
  const cut = cutId ? cuts?.find((c) => c.id === cutId) ?? null : null
  const versionId = search.get('version') ?? (cutId ? cut?.version_id ?? null : asset?.latest_version?.id ?? null)
  const latestCut = cuts?.find(c=>c.asset_id===assetId && c.current) ?? cuts?.find(c=>c.asset_id===assetId)
  const namedCut = cut ?? (versionId ? cuts?.find(c=>c.asset_id===assetId && c.version_id===versionId) : undefined)
  const [toolbar, setToolbar] = React.useState<HTMLDivElement | null>(null)
  const player = React.useRef<MarkPlayerHandle>(null)

  const fps = usePictureRate(assetId, versionId, null)
  const samplePlayer = React.useMemo(() => ({
    video: () => player.current?.video(), fps,
    show: (t: number) => {
      clearSectionStop()
      player.current?.video()?.pause()
      player.current?.seek(t)
    },
  }), [fps])
  const tc = React.useCallback((t: number) => formatTimecode(t, fps), [fps])
  const audition = React.useCallback((start: number, end: number, sequence?: {signal:AbortSignal;done:(ok:boolean)=>void}) => {
    const handle = player.current
    const video = handle?.video()
    if (!video || !handle) return sequence?.done(false)
    const [a, b] = auditionRange(start, end, fps)
    playSection(video, t => handle.seek(t), a, b, fps, sequence)
  }, [fps])

  // The transcript panel talks to the review store, as it does in the
  // viewer: it asks the store to seek, and reads the playhead from it.
  // A metadata refresh must not reset the shared clock to zero and make
  // a deep transcript lay out the beginning of the film a second time.
  React.useLayoutEffect(() => {
    if (!asset) return
    const state = useReviewStore.getState()
    if (state.currentAsset?.id === asset.id) return
    const v = player.current?.video()
    useReviewStore.setState({
      currentAsset: asset as unknown as Asset,
      seekTarget: null,
      playheadTime: v && v.readyState >= 1 ? v.currentTime : 0,
    })
  }, [asset])
  const reportTime = React.useCallback((time: number) => {
    const state = useReviewStore.getState()
    if (state.playheadTime !== time && !player.current?.video()?.seeking) state.setPlayheadTime(time)
  }, [])
  React.useEffect(() => {
    let last = useReviewStore.getState().seekTarget?.id
    const off = useReviewStore.subscribe((s) => {
      const target = s.seekTarget
      if (!target || target.id === last) return
      last = target.id
      player.current?.seek(target.time + 0.01, !!target.play)
      if (target.pause) player.current?.video()?.pause()
    })
    // MarkPlayer reports seeks and timeupdates. Fill the gaps during playback
    // only. Never overwrite a just-clicked line with a pending seek's old time.
    const id = window.setInterval(() => {
      const v = player.current?.video()
      if (v && !v.paused && !v.seeking && v.readyState >= 2) reportTime(v.currentTime)
    }, 100)
    return () => {
      off()
      window.clearInterval(id)
    }
  }, [reportTime])

  // The same keys as every tool (hooks/use-tool-keys); ↑/↓ are the
  // transcript's own, line to line.
  useToolKeys({
    zoomIn: () => player.current?.zoomBar(1),
    zoomOut: () => player.current?.zoomBar(-1),
    zoomWhole: () => player.current?.zoomBar(0),
    videos: () => [player.current?.video()],
    toggle: () => player.current?.toggle(),
    step: (n) => player.current?.step(n),
    home: () => player.current?.seek(0),
    end: () => player.current?.seek(Math.max(0, (player.current?.duration() ?? 0) - 0.01)),
  })

  return (
    <div className="absolute inset-0 flex flex-col bg-bg-primary">
      <div className="mx-auto flex min-h-0 w-full flex-1 flex-col px-3 py-2 sm:px-4 overflow-y-auto">
        <div className="ff-tool-head flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1">
          <h1 className="text-lg font-semibold text-text-primary">Transcript</h1>
          <CutBadge
            projectId={projectId}
            assetId={assetId}
            name={namedCut?.version_name || asset?.name}
            showCurrent={!latestCut || latestCut.version_id === versionId}
            history={label => <CutPicker label={label} projectId={projectId} assetId={assetId} page="transcript" selected={cutId} versionId={versionId} />}
            older={!!cut || (!!namedCut && namedCut.id !== latestCut?.id)}
          />
          {canEdit && (
            <div className="ff-tool-actions ml-auto">
              <InfoTip label="About this tool">What&apos;s said in the cut, line by line, with speakers matched from the scripts you pick. Click a line to play it; ↑/↓ move between lines (Shift for a run); edit, delete or give a speaker to the lit lines from the bar above.</InfoTip>
              <ToolbarMenu label="Share & export" icon={<Share2 className="h-3.5 w-3.5" />}>
                <ShareAsLink projectId={projectId} assetId={assetId} cutName={asset?.name} tab="include_transcript" />
              </ToolbarMenu>
            </div>
          )}
        </div>
        {cut && (
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <span className="min-w-0 flex-1">
              The transcript of {cutLabel(cut).title}{cut.version_number ? ` (v${cut.version_number})` : ''}, an older cut. It belongs to that video, so changes here are kept with it.
            </span>
            <Link href={keepRev(`/projects/${projectId}/assets/${assetId}/transcript`)} replace={revReplace} className="shrink-0 font-medium text-amber-100 hover:underline">
              Go to current
            </Link>
          </div>
        )}
        <div ref={setToolbar} className="shrink-0 pt-2 empty:hidden" />
        <div className="ff-work-split ff-trans-split mt-2 flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
          <div className="min-w-0 lg:flex-1">
            <MarkPlayer
              ref={player}
              onTime={reportTime}
              contextLine={versionId ? <DialogueLine asset={assetId} version={versionId} /> : undefined}
              assetId={assetId}
              versionId={versionId ?? undefined}
              fps={fps}
              tc={tc}
              marks={{ in: null, out: null }}
              onMarks={() => {}}
              zoomable
              noMarks
              ranges={[]}
              picked={null}
              onPick={() => {}}
              maxHeight="max-h-[40vh] lg:max-h-[calc(100vh-12rem)]"
            />
          </div>
          <WorkspaceDivider tool="transcript" />
          <div className="flex min-h-[60dvh] flex-col overflow-hidden rounded-xl border border-border bg-bg-secondary lg:min-h-0 lg:w-[480px] lg:flex-none">
            {versionId ? (
              <SamplePlayer.Provider value={samplePlayer}>
                <TranscriptPanel audition={audition} toolbar={toolbar} key={versionId} assetId={assetId} versionId={versionId} canRequest={canEdit} keyboard />
              </SamplePlayer.Provider>
            ) : (
              <p className="p-4 text-sm text-text-tertiary">Loading…</p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// Subscribe to the panel's cached transcript. Only a change of line redraws this label.
function DialogueLine({asset, version}: {asset: string; version: string}) {
  const {data} = useSWR<Transcript>(transcriptKey(asset, version), null)
  const index = useReviewStore(s => data?.segments ? segmentAt(data.segments, s.playheadTime) : -1)
  const line = data?.segments?.[index]
  const next = useReviewStore(s => {
    if (!data?.segments?.length || index >= 0) return 0
    let lo = 0, hi = data.segments.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (data.segments[mid].start <= s.playheadTime) lo = mid + 1
      else hi = mid
    }
    return Math.ceil((data.segments[lo]?.start ?? s.playheadTime) - s.playheadTime)
  })
  const label = line ? [`${index+1}/${data?.segments.length}`, line.speaker, line.text].filter(Boolean).join(' · ') :
    next ? 'Next line in ' + next + 's' : data ? 'Between lines' : 'Transcript'
  return <span title={label}>{label}</span>
}
