'use client'

/**
 * Picture sync for one cut, on its own (fork). Where the AAF says the picture
 * cuts, the video should cut too. The server checks that on its own; this
 * page shows it: the whole cut on top with every AAF cut marked on its bar,
 * and the cuts listed below (thumbnail, clip name) in their own scrolling
 * list. Click one, or ↑/↓, to land on its first frame and see whether the
 * picture cuts there; the quick look (⤢) shows the frames either side and
 * nudges the sync a frame either way for every tracker.
 */
import { entryTime, useEntryCenter } from '@/hooks/use-entry-center'
import { clockNote, recordClock as placeCut } from '@/lib/record-clock'
import { WorkspaceLoading } from '@/components/editorial/workspace-loading'
import { CutPicker, OlderCutBanner } from '@/components/editorial/cut-history'
import { followingPlayhead, playheadKey } from '@/lib/playhead'
import { BackToPlayhead } from '@/components/editorial/back-to-playhead'
import { revealIn, useHandsOn } from '@/lib/scroll-follow'
import { InfoTip } from '@/components/ui/info-tip'
import { ShareAsLink } from '@/components/editorial/share-as-link'
import { useWorkspacePref } from '@/hooks/use-workspace-pref'
import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import useSWR from 'swr'
import { Download, Maximize2, Share2 } from 'lucide-react'
import { ToolbarMenu } from '@/components/editorial/tracker-toolbar'
import { api, ApiError } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import { TurnoverExport } from '@/components/editorial/turnover-export'
import { OpticalsView } from '@/components/editorial/opticals-view'
import { CutViews } from '@/components/editorial/tool-tabs'
import { CutBadge } from '@/components/editorial/cut-badge'
import { PictureSync } from '@/components/editorial/sync-check'
import { VfxThumb } from '@/components/editorial/vfx-thumb'
import { WorkspaceDivider, WorkspacePlayer as MarkPlayer } from '@/components/editorial/workspace-player'
import { type MarkPlayerHandle } from '@/components/editorial/mark-player'
import { CutTimeline, type TimelineFx } from '@/components/editorial/cut-timeline'
import { useToolKeys } from '@/hooks/use-tool-keys'
import { ToolsToggle } from '@/components/shared/tools-toggle'
import { playSection } from '@/lib/play-section'
import { atFrame } from '@/lib/shot-info'
import { shotAt } from '@/lib/shot-at'
import { useClipInfo } from '@/lib/clip-info'
import { ShotPreview } from '@/components/editorial/shot-preview'
import { ImportAafButton } from '@/components/editorial/edit-import-controls'
import { frameToSeconds, recordClock, recordFrameAt, reelTimecode, timecode } from '@/lib/cue-sheet'
import { FALLBACK_FPS } from '@/lib/frame-rate'
import { shotSeconds, useSourceBase, useVfx, type VfxList } from '@/lib/vfx'
import { originOf, type ZoomOrigin } from '@/lib/zoom-origin'
import { cn } from '@/lib/utils'

type Member = { user_id: string; role: string }
type AssetInfo = { id: string; name: string; latest_version?: { id: string } | null }

/** Cuts listed at a time: a feature has a thousand or more. */
const PAGE = 150

export default function SyncPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const view = useSearchParams().get('view') === 'opticals' ? 'opticals' : 'cuts'
  return view === 'opticals' ? (
    <OpticalsView projectId={projectId} assetId={assetId} />
  ) : (
    <CutListView projectId={projectId} assetId={assetId} />
  )
}

function CutListView({ projectId, assetId }: { projectId: string; assetId: string }) {
  const { user, isSuperAdmin } = useAuthStore()
  const { data: asset } = useSWR<AssetInfo>(`/assets/${assetId}`, (k: string) => api.get<AssetInfo>(k))
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const canEdit = role === 'owner' || role === 'editor'
  const cutId = useSearchParams().get('cut')
  // An older cut is all there is to load when one is open (fork).
  const { list: currentList, mutate, isLoading: loadingCurrent } = useVfx(cutId ? undefined : assetId)
  const { data: older, mutate: mutateOlder, isLoading: loadingOlder } = useSWR<VfxList>(
    cutId ? `/edit-history/${cutId}/vfx` : null,
    (k: string) => api.get<VfxList>(k),
  )
  const list = cutId ? older : currentList
  const isLoading = cutId ? loadingOlder : loadingCurrent
  const imp = list?.import ?? null
  const mediaAsset = cutId ? older?.cut?.asset_id ?? assetId : assetId
  const mediaVersion = cutId
    ? older?.cut?.version_id ?? undefined
    : imp?.newer_video_without_aaf
      ? imp.version_id
      : asset?.latest_version?.id
  const sourceBase = useSourceBase(mediaAsset, mediaVersion, imp)
  // The AAF's frames at the picture's exact rate (fork): 23.976 where the
  // AAF says "24"; true 24 stays 24.
  const fps = imp ? recordClock(imp, sourceBase).rate : FALLBACK_FPS
  const [shown, setShown] = React.useState(PAGE)
  const [current, setCurrent] = React.useState<number | null>(null)
  // The tools above the list, folded away on a phone (fork).
  const [tools, setTools] = useWorkspacePref<boolean>('cut:tools', false)
  const playerRef = React.useRef<MarkPlayerHandle>(null)
  const listRef = React.useRef<HTMLDivElement>(null)
  // Following the playhead waits while a finger is on the list (fork).
  const handsOn = useHandsOn(listRef)
  const [look, setLook] = React.useState<number | null>(null)
  const [origin, setOrigin] = React.useState<ZoomOrigin>(null)
  const [error, setError] = React.useState<string | null>(null)

  // Each stretch between two picture cuts, as the quick look plays it.
  const cuts = React.useMemo(() => imp?.cut_points ?? [], [imp?.cut_points])
  const offset = imp?.frame_offset ?? 0

  const names = imp?.cut_clips ?? []
  // The record frame at a time in the picture (lib/record-clock: rates and
  // timecode origins kept apart), with this tool's nudge.
  const recAt = (t: number) => (imp ? recordFrameAt(t, imp, sourceBase, offset) : 0)
  // Where each AAF cut plays in the video: its record frame, plus the frames
  // the picture runs late.
  const cutSeconds = React.useMemo(
    () => (imp ? cuts.map((c) => frameToSeconds(c + offset, imp, sourceBase)) : []),
    [cuts, imp, sourceBase, offset],
  )
  const entryKey = playheadKey(mediaAsset, mediaVersion)
  useEntryCenter(listRef, entryKey, list => {
    const t = entryTime(entryKey, playerRef.current?.video())
    if (t === null || !cutSeconds.length || handsOn()) return null
    const i = Math.max(0, atFrame(cutSeconds, t + 1e-4))
    // Include the following page if the target is near a pagination seam.
    const needed = Math.min(cutSeconds.length, i + 25)
    if (needed > shown) {
      setShown(Math.ceil(needed / PAGE) * PAGE)
      return null
    }
    return list.querySelector('[data-cut-row="' + i + '"]')
  })
  // Dissolves and fades on the picture, in seconds of the video (fork).
  const fx = React.useMemo<TimelineFx | undefined>(() => {
    const pf = imp?.picture_fx
    if (!imp || !pf) return undefined
    const s = (f: number) => frameToSeconds(f + offset, imp, sourceBase)
    return {
      dissolves: pf.dissolves.map(([a, b]) => [s(a), s(b)] as [number, number]),
      fades: pf.fades.map(([a, b, k]) => [s(a), s(b), k] as [number, number, 'in' | 'out']),
    }
  }, [imp, offset, sourceBase])
  const followRef = React.useRef<((t?: number) => void) | null>(null)
  // Reuse the timeline's animation clock so a short shot isn't missed
  // between the media element's less frequent timeupdate events.
  const playerTime = React.useCallback(() => {
    const player = playerRef.current
    const time = player?.time() ?? 0
    const video = player?.video()
    if (video && video.readyState >= 1 && !video.paused) followRef.current?.(time)
    return time
  }, [])
  const playerDuration = React.useCallback(() => playerRef.current?.duration() ?? 0, [])
  const tcOf = (t: number) => timecode(recAt(t), fps)
  const [focus, setFocus] = React.useState<{ a: number; b: number; key: number } | null>(null)
  const goTo = (i: number, move = true) => {
    if (i < 0 || i >= cuts.length) return
    setCurrent(i)
    setFocus(null)
    if (i >= shown) setShown(Math.ceil((i + 1) / PAGE) * PAGE)
    // Half a frame in: the cut's first frame on screen.
    if (move) playerRef.current?.seek(cutSeconds[i] + 0.5 / fps)
    requestAnimationFrame(() => revealIn(listRef.current, listRef.current?.querySelector(`[data-cut-row="${i}"]`)))
  }
  // The same keys as every tool (hooks/use-tool-keys).
  const timelineCtl = React.useRef<{ zoom: (dir: 1 | -1) => void; whole: () => void } | null>(null)
  const [info, toggleInfo] = useClipInfo()
  // Double-click a row (fork): the timeline zooms to the shot, lit, and it
  // plays through once.
  const playRow = (i: number) => {
    if (i < 0 || i >= cuts.length) return
    // Picked without a seek of its own: playSection makes the one seek, to
    // the same frame I lands on.
    goTo(i, false)
    const a = cutSeconds[i]
    const b = cutSeconds[i + 1] ?? a + 4
    setFocus((f) => ({ a, b, key: (f?.key ?? 0) + 1 }))
    playSection(playerRef.current?.video(), (t) => playerRef.current?.seek(t), a, b, fps)
  }
  // I and O (fork): the head or the tail (its last frame) of the shot picked
  // in the list, or of the one playing when none is.
  const toEdge = (end: boolean) => {
    const i = current ?? shotAt(cutSeconds, playerRef.current?.time() ?? 0)
    if (i < 0 || i >= cutSeconds.length) return
    const a = cutSeconds[i]
    const b = cutSeconds[i + 1] ?? playerRef.current?.duration() ?? a + 1
    playerRef.current?.video()?.pause()
    playerRef.current?.seek(end ? Math.max(a, b - 1 / fps) + 0.5 / fps : a + 0.5 / fps)
  }
  useToolKeys({
    enabled: look === null,
    markIn: () => toEdge(false),
    markOut: () => toEdge(true),
    videos: () => [playerRef.current?.video()],
    toggle: () => {
      // Played on by hand (fork): the double-clicked row's outline goes.
      setFocus(null)
      playerRef.current?.toggle()
    },
    step: (n) => {
      playerRef.current?.step(n)
      followRef.current?.()
    },
    home: () => playerRef.current?.seek(0),
    end: () => playerRef.current?.seek(Math.max(0, (playerRef.current?.duration() ?? 0) - 0.01)),
    prev: () => goToRef.current?.(-1),
    next: () => goToRef.current?.(1),
    open: () => {
      if (current !== null) setLook(current)
    },
    escape: () => setCurrent(null),
    zoomIn: () => timelineCtl.current?.zoom(1),
    zoomOut: () => timelineCtl.current?.zoom(-1),
    zoomWhole: () => timelineCtl.current?.whole(),
    info: toggleInfo,
  })
  const goToRef = React.useRef<((by: number) => void) | null>(null)
  // After a frame step: the row of the shot now on screen (fork), so ← on a
  // cut's first frame lands on the shot before's last frame, highlighted.
  React.useEffect(() => {
    followRef.current = (at?: number) => {
      const t = at ?? playerRef.current?.time() ?? 0
      const i = atFrame(cutSeconds, t + 1e-4)
      const next = i < 0 ? null : i
      if (next === current) return
      setCurrent(next)
      if (next !== null) {
        if (next >= shown) setShown(Math.ceil((next + 1) / PAGE) * PAGE)
        requestAnimationFrame(() => {
          if (followingPlayhead() && !handsOn()) revealIn(listRef.current, listRef.current?.querySelector(`[data-cut-row="${next}"]`), {block:'follow'})
        })
      }
    }
    goToRef.current = (by: number) => {
      if (!cutSeconds.length) return
      if (current === null) {
        // From where the player is: the next cut after it, or the one before.
        const t = playerRef.current?.time() ?? 0
        const next = cutSeconds.findIndex((c) => c > t + 0.01)
        goTo(by > 0 ? (next < 0 ? cutSeconds.length - 1 : next) : Math.max(0, (next < 0 ? cutSeconds.length : next) - 1))
      } else goTo(current + by)
    }
  })

  const saveOffset = async (frames: number) => {
    const url = cutId ? `/edit-history/${cutId}/frame-offset` : `/assets/${assetId}/frame-offset`
    const fix = (cur?: VfxList) => (cur && cur.import ? { ...cur, import: { ...cur.import, frame_offset: frames } } : cur)
    if (cutId) void mutateOlder(fix, { revalidate: false })
    else void mutate(fix, { revalidate: false })
    try {
      await api.put(url, { frames })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save picture sync")
    }
  }

  const at = look === null ? null : cuts[look]
  const until = look === null ? null : cuts[look + 1] ?? (at ?? 0) + fps * 4
  return (
    <div className="absolute inset-0 flex flex-col bg-bg-primary">
      <div className="mx-auto flex min-h-0 w-full flex-1 flex-col px-3 py-2 sm:px-4 overflow-y-auto">
        <div className="shrink-0">
          <div className="ff-tool-head flex flex-wrap items-center gap-x-4 gap-y-1">
            <h1 className="shrink-0 text-base font-semibold text-text-primary">Cut List</h1>
            <CutViews assetId={assetId} />
            <CutBadge
              projectId={projectId}
              assetId={assetId}
              name={cutId ? older?.cut?.version_name || older?.cut?.asset_name || asset?.name : asset?.name}
              history={label => <CutPicker label={label} projectId={projectId} assetId={assetId} page="sync" selected={cutId} canEdit={canEdit} />}
              aaf={imp?.sequence_name}
              sync={imp && (<PictureSync
                  key={mediaVersion ?? 'newest'}
                  syncUrl={cutId ? `/edit-history/${cutId}/picture-sync` : `/assets/${assetId}/picture-sync`}
                  offset={imp.frame_offset ?? null}
                  canEdit={canEdit}
                  onSave={saveOffset}
                  onFound={() => void (cutId ? mutateOlder() : mutate())}
                />)}
              note={imp ? clockNote(placeCut(imp, sourceBase), sourceBase) : null}
              older={!!cutId}
            />
            {canEdit && !cutId && (
              <div className="ff-tool-actions ml-auto">
                <InfoTip label="About this tool">Every picture cut in the AAF, where it plays in the video. On a cut, the new shot should be on screen: if it&apos;s a frame early or late, the picture sync is off, which the check above finds and fixes for every tool. Dissolves and fades show on the timeline.</InfoTip>
                <ToolbarMenu label="Share & export" icon={<Share2 className="h-3.5 w-3.5" />}>
                  <ShareAsLink projectId={projectId} assetId={assetId} cutName={asset?.name} tab="include_cutlist" />
                  <button
                    type="button"
                    onClick={async () => {
                      setError(null)
                      try {
                        const r = await api.get<{ url: string }>(`/assets/${assetId}/edit-import/aaf`)
                        window.open(r.url, '_blank', 'noopener')
                      } catch (err) {
                        setError(err instanceof ApiError ? err.message : "Couldn't get the AAF")
                      }
                    }}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                  >
                    <Download className="h-4 w-4" /> The AAF it was imported from
                  </button>
                  <div className="border-t border-border px-2 py-2">
                    <ImportAafButton assetId={assetId} hasImport label="Import the AAF again" onDone={() => void mutate()} />
                    <p className="mt-1 text-[11px] text-text-tertiary">For effects with their settings, titles and comps, Fluid Morphs by name, and the collapsed AAF.</p>
                  </div>
                  <TurnoverExport assetId={assetId} />
                </ToolbarMenu>
              </div>
            )}
          </div>

          {cutId && older?.cut && (
            <OlderCutBanner cut={older.cut} currentHref={`/projects/${projectId}/assets/${assetId}/sync`} canEdit={canEdit} />
          )}
          {!imp && !isLoading && (
            <div className="mt-6 rounded-xl border border-dashed border-border p-8 text-center text-sm text-text-tertiary">
              <p>No AAF for this cut yet. Import the AAF it was exported with to check its picture sync.</p>
              {canEdit && (
                <div className="mt-4 flex justify-center">
                  <ImportAafButton assetId={assetId} hasImport={false} onDone={() => void mutate()} />
                </div>
              )}
            </div>
          )}

          {imp && error && <p className="mt-2 text-xs text-status-error">{error}</p>}
        </div>

        {!imp && isLoading && <WorkspaceLoading layout="player" />}
        {imp && (
          // The picture and the cut list side by side on a wide window (fork),
          // one above the other on a narrow one, so the list always has room.
          <div className="ff-work-split ff-sync-split mt-2 flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
              <div className="min-w-0 lg:flex-1">
                <MarkPlayer
                  ref={playerRef}
                  assetId={mediaAsset}
                  versionId={mediaVersion}
                  fps={fps}
                  tc={tcOf}
                  reels={imp?.reels?.map(r=>({at:frameToSeconds(r.frame + offset, imp!, sourceBase), reel:r.reel}))}
                  reelTc={imp.reels?.length ? t => reelTimecode(recAt(t), imp) : undefined}
                  marks={{ in: null, out: null }}
                  onMarks={() => {}}
                  noMarks
                  ticks
                  zoomable
                  // Wherever it goes (played, clicked or dragged on the bar), the
                  // cut it's in is the one lit, on the bar and in the list (fork).
                  onTime={(t) => followRef.current?.(t)}
                  maxHeight="max-h-[34vh] lg:max-h-[calc(100vh-22rem)]"
                  info={(t) => {
                    // The clip on screen and its source timecode (fork).
                    const i = atFrame(cutSeconds, t + 1e-4)
                    if (i < 0) return null
                    const src = imp.cut_src?.[i]
                    const into = Math.floor((t - cutSeconds[i]) * fps + 1e-6)
                    // Under the longplay timecode: the reel's, then the clip (fork).
                    const frame = recAt(t)
                    return (
                      <>
                        {imp.reels?.length > 0 && (
                          <span className="rounded bg-black/65 px-2 py-0.5 font-mono text-[12px] text-white/80" title="Reel timecode">{reelTimecode(frame, imp)}</span>
                        )}
                        <span className="rounded bg-black/65 px-2 py-0.5 text-[12px] text-white">
                          {names[i] || 'Clip'}
                          {src ? <span className="ml-2 font-mono text-white/70">{timecode(src[0] + Math.round((into * (src[1] || fps)) / fps), Math.round(src[1] || fps))}</span> : null}
                        </span>
                      </>
                    )
                  }}
                  // Each cut runs to the next one (fork): the picked one's
                  // stretch lights up on the bar.
                  ranges={cutSeconds.map((t, i) => ({ id: String(i), detail: imp.cut_src?.[i] ? 'Src ' + timecode(imp.cut_src[i]![0], Math.round(imp.cut_src[i]![1] || fps)) : undefined, t_in: t, t_out: cutSeconds[i + 1] ?? t + 4, label: `Cut ${i + 1}${names[i] ? ` · ${names[i]}` : ''}` }))}
                  picked={current === null ? null : String(current)}
                  onPick={(id) => goTo(Number(id))}
                  action={
                    <span className="order-last basis-full text-[11px] text-text-tertiary max-sm:hidden">
                      ↑/↓ cut to cut · double-click a row to play it · I/O its head and tail · ←/→ a frame (into the next or previous shot) · Space play. On a cut, the new shot should be on screen.
                    </span>
                  }
                />
                <div className={cn(!tools && 'max-md:hidden')}>
                <CutTimeline reels={imp?.reels?.map(r=>({at:frameToSeconds(r.frame + offset, imp!, sourceBase), reel:r.reel}))} fps={sourceBase?.fps || fps} tc={tcOf}
                  fitPicked
                  cuts={cutSeconds}
                  names={names}
                  picked={current}
                  onPick={(i) => goTo(i)}
                  onSeek={(t) => playerRef.current?.seek(t)}
                  time={playerTime}
                  duration={playerDuration}
                  fx={fx}
                  controls={timelineCtl}
                  focus={current !== null && focus?.a === cutSeconds[current] ? focus : null}
                />
                </div>
              </div>
            <WorkspaceDivider tool="sync" />
            <div className="flex min-h-0 flex-1 flex-col lg:w-[440px] lg:flex-none">
              <div className="flex items-center gap-2">
                <h2 className="min-w-0 flex-1 text-sm font-semibold text-text-primary">
                  Picture cuts <span className="font-normal text-text-tertiary">· {cuts.length.toLocaleString()} in the AAF</span>
                </h2>
                {/* On a phone (fork): the picture sync check and the timeline
                    fold away, so the list gets the room. */}
                <ToolsToggle open={tools} onToggle={() => setTools((t) => !t)} />
              </div>
        {cuts.length === 0 && (
          <p className="mt-2 text-sm text-text-tertiary">The AAF has no picture cuts to check against (one clip, or only titles).</p>
        )}
        {cuts.length > 0 && (
          <div
            ref={listRef}
            // More cuts as you near the end of the list (fork), no button to press.
            onScroll={(e) => {
              const el = e.currentTarget
              if (shown < cuts.length && el.scrollTop + el.clientHeight > el.scrollHeight - 400) setShown((n) => n + PAGE)
            }}
            className="ff-dock-room mt-2 min-h-[8rem] flex-1 touch-pan-y overflow-y-auto overscroll-contain rounded-xl border border-border max-lg:min-h-[60dvh]"
          >
            {cuts.slice(0, shown).map((frame, i) => (
              <div
                key={frame}
                data-cut-row={i}
                role="button"
                tabIndex={-1}
                onClick={() => goTo(i)}
                onDoubleClick={() => playRow(i)}
                title="Click to fit this shot in the timeline. Double-click to play it"
                className={cn(
                  'flex w-full cursor-pointer select-none items-center gap-3 border-b border-border px-3 py-1.5 text-left text-sm outline-none last:border-b-0 focus:outline-none focus-visible:outline-none',
                  current === i ? 'bg-accent-muted' : 'hover:bg-bg-hover',
                )}
              >
                <span className="w-10 shrink-0 text-right text-xs text-text-tertiary">{i + 1}</span>
                {mediaVersion && (
                  <VfxThumb
                    assetId={mediaAsset}
                    versionId={mediaVersion}
                    seconds={cutSeconds[i] + Math.min(0.5, Math.max(0.15, ((cutSeconds[i + 1] ?? cutSeconds[i] + 1) - cutSeconds[i]) / 2))}
                    className="h-10 w-[71px] shrink-0"
                  />
                )}
                {/* Longplay timecode, the reel's under it (fork). */}
                <span className="flex shrink-0 flex-col leading-tight">
                  <span className="font-mono text-xs text-text-primary">{timecode(frame, fps)}</span>
                  {imp.reels?.length > 0 && <span className="font-mono text-[11px] text-text-tertiary" title="Reel timecode">{reelTimecode(frame, imp)}</span>}
                </span>
                <span className="min-w-0 flex-1 truncate text-xs text-text-secondary" title={names[i]}>{names[i] || ''}</span>
                {info && imp.cut_src?.[i] && (
                  <span className="shrink-0 font-mono text-[11px] text-text-tertiary" title="Source timecode">
                    {timecode(imp.cut_src[i]![0], Math.round(imp.cut_src[i]![1] || fps))}
                  </span>
                )}
                <span className="hidden text-xs text-text-tertiary sm:inline">
                  {cuts[i + 1] ? `${cuts[i + 1] - frame}f` : 'last'}
                </span>
                <button
                  type="button"
                  title="Quick look: the frames either side, and nudge the sync"
                  onClick={(e) => {
                    e.stopPropagation()
                    setOrigin(originOf(e.currentTarget))
                    setLook(i)
                  }}
                  className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            {shown < cuts.length && (
              <button type="button" onClick={() => setShown((n) => n + PAGE)} className="w-full py-2.5 text-sm text-accent hover:bg-bg-hover">
                Show more ({(cuts.length - shown).toLocaleString()} left)
              </button>
            )}
            <BackToPlayhead finder={{
              data: cuts, rate: fps, names, metadata: imp, count: cuts.length, load:i=>{if(i>=shown)setShown(Math.ceil((i+1)/PAGE)*PAGE)},
              fields: i => { const r = cuts[i]; return [names[i],timecode(r,fps),reelTimecode(r,imp)] },
              target: i => `[data-cut-row="${i}"]`,
            }}
              listRef={listRef}
              selector={current !== null ? `[data-cut-row="${current}"]` : null}
              onReturn={() => {
                if (current !== null && current >= shown) setShown(Math.ceil((current + 1) / PAGE) * PAGE)
              }}
            />
          </div>
        )}
            </div>
          </div>
        )}
      </div>

      {imp && look !== null && at !== null && until !== null && (
        <ShotPreview
          assetId={mediaAsset}
          versionId={mediaVersion}
          shot={{
            key: `cut-${at}`,
            title: `Cut ${look + 1} of ${cuts.length}`,
            subtitle: `${timecode(at, fps)} · ${until - at}f to the next cut`,
            start: shotSeconds(at, imp, sourceBase),
            end: frameToSeconds(until, imp, sourceBase),
            frames: until - at,
          }}
          fps={fps}
          origin={origin}
          offset={offset}
          handles={8}
          recordIn={at}
          note="From this cut to the next · handles show the frames either side"
          onOffset={canEdit ? (n) => void saveOffset(n) : undefined}
          onPrev={look > 0 ? () => setLook(look - 1) : undefined}
          onNext={look < cuts.length - 1 ? () => setLook(look + 1) : undefined}
          onClose={() => setLook(null)}
        />
      )}
    </div>
  )
}
