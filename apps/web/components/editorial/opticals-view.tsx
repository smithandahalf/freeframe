'use client'

/**
 * Opticals for one cut (fork), a view of the Cut list: every effect on the picture tracks that are
 * seen (resizes, 3D warps, speed changes, keys, stabilizes), every
 * transition, and effects with no clip under them, with the settings that
 * matter for the online. The show's standard reframe, shared by most
 * clips, is left out and said once. Click a row, or ↑/↓, to see it;
 * double-click to zoom the timeline to it and play it; the quick look (⤢)
 * plays it with handles.
 */
import { entryTime, nearestSpan, useEntryCenter } from '@/hooks/use-entry-center'
import { clockNote, recordClock as placeCut } from '@/lib/record-clock'
import { CutTimeline, type TimelineFx } from '@/components/editorial/cut-timeline'
import { byRecord, KIND_COLOR, opticalName, opticalSrc, vfxRowsOf } from '@/lib/opticals'
import { ToolsToggle } from '@/components/shared/tools-toggle'
import { playSection } from '@/lib/play-section'
import { shotAt, shotsTouched } from '@/lib/shot-at'
import { WorkspaceLoading } from '@/components/editorial/workspace-loading'
import { CutPicker, OlderCutBanner } from '@/components/editorial/cut-history'
import { useWorkspacePref } from '@/hooks/use-workspace-pref'
import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import useSWR from 'swr'
import { Download, KeyRound, Maximize2, Share2 } from 'lucide-react'
import { InfoTip } from '@/components/ui/info-tip'
import { ToolbarMenu } from '@/components/editorial/tracker-toolbar'
import { api } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { CutViews } from '@/components/editorial/tool-tabs'
import { CutBadge } from '@/components/editorial/cut-badge'
import { VfxThumb } from '@/components/editorial/vfx-thumb'
import { WorkspaceDivider, WorkspacePlayer as MarkPlayer } from '@/components/editorial/workspace-player'
import { type MarkPlayerHandle } from '@/components/editorial/mark-player'
import { useToolKeys } from '@/hooks/use-tool-keys'
import { useClipInfo } from '@/lib/clip-info'
import { ShotPreview } from '@/components/editorial/shot-preview'
import { ImportAafButton } from '@/components/editorial/edit-import-controls'
import { frameToSeconds, recordClock, recordFrameAt, reelTimecode, timecode, type Optical } from '@/lib/cue-sheet'
import { FALLBACK_FPS } from '@/lib/frame-rate'
import { shotSeconds, useSourceBase, useVfx, type VfxList } from '@/lib/vfx'
import { originOf, type ZoomOrigin } from '@/lib/zoom-origin'
import { BackToPlayhead } from '@/components/editorial/back-to-playhead'
import { activeRows, followingPlayhead, playheadKey } from '@/lib/playhead'
import { revealIn, useHandsOn } from '@/lib/scroll-follow'
import { cn } from '@/lib/utils'

type Member = { user_id: string; role: string }
type AssetInfo = { id: string; name: string; latest_version?: { id: string } | null }


function csvCell(v: string | number) {
  const s = String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function OpticalsView({ projectId, assetId }: { projectId: string; assetId: string }) {
  const { user, isSuperAdmin } = useAuthStore()
  const { data: asset } = useSWR<AssetInfo>(`/assets/${assetId}`, (k: string) => api.get<AssetInfo>(k))
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const canEdit = role === 'owner' || role === 'editor'
  const request = useSearchParams()
  const cutId = request.get('cut')
  // An older cut is all there is to load when one is open (fork).
  const { list: currentList, mutate, isLoading: loadingCurrent } = useVfx(cutId ? undefined : assetId)
  const { data: older, isLoading: loadingOlder } = useSWR<VfxList>(cutId ? `/edit-history/${cutId}/vfx` : null, (k: string) =>
    api.get<VfxList>(k),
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
  const offset = imp?.frame_offset ?? 0
  // The record frame at a time in the picture (lib/record-clock: rates and
  // timecode origins kept apart), with this tool's nudge.
  const recAt = (t: number) => (imp ? recordFrameAt(t, imp, sourceBase, offset) : 0)

  const all = React.useMemo(() => imp?.opticals?.rows ?? [], [imp?.opticals?.rows])
  // Each VFX shot with the clips under it (fork), as rows of their own, so
  // the plates a shot is made from stay in view beside the effects.
  const [savedPlates, setPlates] = useWorkspacePref<boolean>('opticals:plates', true)
  // Each plate's own optical (fork): its effects and settings are shown on
  // the plate, and the optical isn't listed again on its own.
  const { vfxRows, folded } = React.useMemo(() => vfxRowsOf(all, imp?.vfx_plates ?? []), [imp?.vfx_plates, all])
  const [label, setLabel] = React.useState<string | null>(null)
  const [savedKeyframes, setKeyframedOnly] = useWorkspacePref<boolean>('opticals:keyframes', false)
  // The filters above the list, folded away on a phone (fork).
  const [tools, setTools] = useWorkspacePref<boolean>('opticals:tools', false)
  const [track, setTrack] = React.useState<string>('all')
  const tracks = React.useMemo(() => Array.from(new Set(all.map((o) => o.track))).sort(), [all])
  const counts = React.useMemo(() => {
    const c = new Map<string, number>()
    for (const o of all) for (const f of o.fx) c.set(f.label, (c.get(f.label) ?? 0) + 1)
    return [...c.entries()].sort((a, b) => b[1] - a[1])
  }, [all])
  const linkIndex = request.get('focusVersion') === mediaVersion && request.has('focusRow') ? Number(request.get('focusRow')) : -1
  const linked = all[linkIndex]
  const [dismissed,setDismissed] = React.useState<Optical | null>(null)
  const jump = linked && linked !== dismissed
  const plates = !jump && savedPlates
  const keyframedOnly = !jump && savedKeyframes
  const rows = React.useMemo(() => {
    const fx = all.filter(
      (o) =>
        (track === 'all' || o.track === track) &&
        (!label || o.fx.some((f) => f.label === label)) &&
        (!keyframedOnly || o.fx.some((f) => f.keyframed)),
    )
    if (!plates || label || keyframedOnly) return [...fx].sort(byRecord)
    const shots = vfxRows.filter((v) => track === 'all' || v.fx.some((f) => f.label.startsWith(`${track} · `)))
    return [...fx.filter((o) => !folded.has(o)), ...shots].sort(byRecord)
  }, [all, vfxRows, folded, plates, track, label, keyframedOnly])

  const secOf = React.useCallback((f: number) => (imp ? frameToSeconds(f + offset, imp, sourceBase) : 0), [imp, offset, sourceBase])
  const [current, setCurrent] = React.useState<number | null>(null)
  const [look, setLook] = React.useState<number | null>(null)
  const [origin, setOrigin] = React.useState<ZoomOrigin>(null)
  const playerRef = React.useRef<MarkPlayerHandle>(null)
  const listRef = React.useRef<HTMLDivElement>(null)
  const tcOf = (t: number) => timecode(recAt(t), fps)

  // The effects at the playhead (fork): every layer there, lightly lit and
  // brought into view, without picking one or moving the playhead.
  const [live, setLive] = React.useState<number[]>([])
  const handsOn = useHandsOn(listRef)
  const entryKey = playheadKey(mediaAsset, mediaVersion)
  useEntryCenter(listRef, entryKey, list => {
    const t = entryTime(entryKey, playerRef.current?.video())
    if (t === null || handsOn()) return null
    const i = jump ? rows.indexOf(linked) : nearestSpan(rows, recAt(t), r => [r.in,r.out])
    return list.querySelector('[data-optical-row="' + i + '"]')
  })
  const followLive = (t: number) => {
    const frame = recAt(t)
    const next = activeRows(rows, frame)
    if (next.length === live.length && next.every((x, k) => x === live[k])) return
    setLive(next)
    if (next.length && followingPlayhead() && !handsOn())
      requestAnimationFrame(() => revealIn(listRef.current, listRef.current?.querySelector(`[data-optical-row="${next[0]}"]`), {block:'follow'}))
  }
  const followRef = React.useRef(followLive)
  React.useEffect(() => {
    followRef.current = followLive
  })

  const [focus, setFocus] = React.useState<{ a: number; b: number; key: number } | null>(null)
  const goTo = (i: number, move = true) => {
    if (i < 0 || i >= rows.length) return
    setCurrent(i)
    setFocus(null)
    if (move) playerRef.current?.seek(secOf(rows[i].in) + 0.5 / fps)
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-optical-row="${i}"]`)?.scrollIntoView({ block: 'nearest' }))
  }
  const goToRef = React.useRef<((by: number) => void) | null>(null)
  React.useEffect(() => {
    goToRef.current = (by: number) => {
      if (!rows.length) return
      if (current === null) {
        const t = playerRef.current?.time() ?? 0
        const next = rows.findIndex((o) => secOf(o.in) > t + 0.01)
        goTo(by > 0 ? (next < 0 ? rows.length - 1 : next) : Math.max(0, (next < 0 ? rows.length : next) - 1))
      } else goTo(current + by)
    }
  })
  const [info, toggleInfo] = useClipInfo()
  // Double-click a row (fork): the timeline zooms to it, lit, and it plays
  // through once.
  const playRow = (i: number) => {
    const o = rows[i]
    if (!o) return
    goTo(i, false)
    const a = secOf(o.in)
    const b = secOf(o.out)
    setFocus((f) => ({ a, b, key: (f?.key ?? 0) + 1 }))
    playSection(playerRef.current?.video(), (t) => playerRef.current?.seek(t), a, b, fps)
  }
  const timelineCtl = React.useRef<{ zoom: (dir: 1 | -1) => void; whole: () => void } | null>(null)
  const playerTime = React.useCallback(() => playerRef.current?.time() ?? 0, [])
  const playerDuration = React.useCallback(() => playerRef.current?.duration() ?? 0, [])
  const cutSeconds = React.useMemo(() => (imp?.cut_points ?? []).map((c) => secOf(c)), [imp?.cut_points, secOf])
  const timelineFx = React.useMemo<TimelineFx | undefined>(() => {
    const pf = imp?.picture_fx
    if (!pf) return undefined
    return {
      dissolves: pf.dissolves.map(([a, b]) => [secOf(a), secOf(b)] as [number, number]),
      fades: pf.fades.map(([a, b, k]) => [secOf(a), secOf(b), k] as [number, number, 'in' | 'out']),
    }
  }, [imp?.picture_fx, secOf])
  // Shots with opticals in them (fork): bold on the timeline, always.
  const hot = React.useMemo(
    () => shotsTouched(cutSeconds, rows.filter((o) => o.kind !== 'vfx').map((o) => [secOf(o.in), secOf(o.out)] as [number, number])),
    [cutSeconds, rows, secOf],
  )
  // I and O (fork): the head or the tail (its last frame) of the row picked,
  // or of the shot playing when none is.
  const stretch = (): [number, number] | null => {
    if (current !== null && rows[current]) return [secOf(rows[current].in), secOf(rows[current].out)]
    const i = shotAt(cutSeconds, playerRef.current?.time() ?? 0)
    if (i < 0) return null
    return [cutSeconds[i], cutSeconds[i + 1] ?? playerRef.current?.duration() ?? cutSeconds[i] + 1]
  }
  const toEdge = (end: boolean) => {
    const s = stretch()
    if (!s) return
    playerRef.current?.video()?.pause()
    playerRef.current?.seek(end ? Math.max(s[0], s[1] - 1 / fps) + 0.5 / fps : s[0] + 0.5 / fps)
  }
  useToolKeys({
    enabled: look === null,
    markIn: () => toEdge(false),
    markOut: () => toEdge(true),
    zoomIn: () => timelineCtl.current?.zoom(1),
    zoomOut: () => timelineCtl.current?.zoom(-1),
    zoomWhole: () => timelineCtl.current?.whole(),
    videos: () => [playerRef.current?.video()],
    toggle: () => {
      // Played on by hand (fork): the double-clicked row's outline goes; the
      // picked row stays lit softly.
      setFocus(null)
      playerRef.current?.toggle()
    },
    step: (n) => playerRef.current?.step(n),
    home: () => playerRef.current?.seek(0),
    end: () => playerRef.current?.seek(Math.max(0, (playerRef.current?.duration() ?? 0) - 0.01)),
    prev: () => goToRef.current?.(-1),
    next: () => goToRef.current?.(1),
    open: () => {
      if (current !== null) setLook(current)
    },
    escape: () => setCurrent(null),
    info: toggleInfo,
  })

  const exportCsv = () => {
    const head = ['#', 'Record in', 'Record out', 'Duration', 'Track', 'Clip', 'Source in', 'Kind', 'Effect', 'Settings', 'Keyframed']
    const lines = [head.join(',')]
    rows.forEach((o, i) => {
      for (const f of o.fx) {
        lines.push(
          [i + 1, timecode(o.in, fps), timecode(o.out, fps), o.out - o.in, o.track, opticalName(o), opticalSrc(o, fps) ?? '', o.kind, f.label, f.settings, f.keyframed ? 'yes' : '']
            .map(csvCell)
            .join(','),
        )
      }
    })
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${(asset?.name || 'Cut').replace(/[^\w .-]+/g, '')} opticals.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  const lookRow = look === null ? null : rows[look] ?? null
  const noOpticalsYet = !!imp && !imp.opticals
  return (
    <div className="absolute inset-0 flex flex-col bg-bg-primary">
      <div className="mx-auto flex min-h-0 w-full flex-1 flex-col px-3 py-2 sm:px-4 overflow-y-auto">
        <div className="shrink-0">
          <div className="ff-tool-head flex flex-wrap items-center gap-x-4 gap-y-1">
            <h1 className="shrink-0 text-base font-semibold text-text-primary">Opticals</h1>
            <CutViews assetId={assetId} />
            <CutBadge
              projectId={projectId}
              assetId={assetId}
              name={cutId ? older?.cut?.version_name || older?.cut?.asset_name || asset?.name : asset?.name}
              history={label => <CutPicker label={label} projectId={projectId} assetId={assetId} page="sync?view=opticals" selected={cutId} canEdit={canEdit} />}
              aaf={imp?.sequence_name}
              note={imp ? clockNote(placeCut(imp, sourceBase), sourceBase) : null}
              older={!!cutId}
            />
            {imp && (
              <div className="ff-tool-actions ml-auto">
                <InfoTip label="About this tool">
                  Every effect on the video tracks that are seen: resizes, 3D warps, speed changes, keys, stabilizes and more, with the settings that
                  matter for the online, plus dissolves, Fluid Morphs and fades. Effects with no clip under them (over the tracks below, a submaster)
                  are listed too. The reframe most clips share, the show&apos;s standard extraction, is left out.
                </InfoTip>
                <ToolbarMenu label="Share & export" icon={<Share2 className="h-3.5 w-3.5" />}>
                  <button
                    type="button"
                    onClick={exportCsv}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                  >
                    <Download className="h-4 w-4" /> Opticals list (CSV)
                  </button>
                </ToolbarMenu>
              </div>
            )}
          </div>

          {cutId && older?.cut && (
            <OlderCutBanner cut={older.cut} currentHref={`/projects/${projectId}/assets/${assetId}/sync?view=opticals`} canEdit={canEdit} />
          )}
          {!imp && !isLoading && (
            <div className="mt-6 rounded-xl border border-dashed border-border p-8 text-center text-sm text-text-tertiary">
              <p>No AAF for this cut yet. Import the AAF it was exported with to list its opticals.</p>
              {canEdit && (
                <div className="mt-4 flex justify-center">
                  <ImportAafButton assetId={assetId} hasImport={false} onDone={() => void mutate()} />
                </div>
              )}
            </div>
          )}
        </div>

        {!imp && isLoading && <WorkspaceLoading layout="player" />}
        {imp && <div className="ff-opt-actions mt-2 max-h-[16dvh] shrink-0 overflow-y-auto">
              {/* On a phone (fork): the filters fold away, so the list gets the room. */}
              <div className="mb-1.5 flex items-center gap-2 md:hidden">
                <span className="min-w-0 flex-1 text-sm font-semibold text-text-primary">
                  Opticals <span className="font-normal text-text-tertiary">· {rows.length.toLocaleString()}</span>
                </span>
                <ToolsToggle open={tools} onToggle={() => setTools((t) => !t)} on={!!label || keyframedOnly || track !== 'all'} />
              </div>
              <div className={cn('flex flex-wrap items-center gap-1.5', !tools && 'max-md:hidden')}>
                <button
                  type="button"
                  onClick={() => setLabel(null)}
                  className={cn('rounded-full px-2.5 py-0.5 text-xs', !label ? 'bg-accent-muted text-text-primary' : 'bg-bg-tertiary text-text-secondary')}
                >
                  All · {all.length}
                </button>
                {counts.map(([l, n]) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => {
                      setLabel(label === l ? null : l)
                      setCurrent(null)
                    }}
                    className={cn('rounded-full px-2.5 py-0.5 text-xs', label === l ? 'bg-accent-muted text-text-primary' : 'bg-bg-tertiary text-text-secondary hover:text-text-primary')}
                  >
                    {l} · {n}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setDismissed(linked ?? null); setKeyframedOnly(!keyframedOnly)
                    setCurrent(null)
                  }}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs',
                    keyframedOnly ? 'bg-accent-muted text-text-primary' : 'bg-bg-tertiary text-text-secondary hover:text-text-primary',
                  )}
                >
                  <KeyRound className="h-3 w-3" /> Keyframed
                </button>
                {vfxRows.length > 0 && (
                  <button
                    type="button"
                    title="Each VFX shot with the clips under it: the plates it's made from, with their source timecode"
                    onClick={() => {
                      setDismissed(linked ?? null); setPlates(!plates)
                      setCurrent(null)
                    }}
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-xs',
                      plates ? 'bg-fuchsia-500/20 text-fuchsia-200' : 'bg-bg-tertiary text-text-secondary hover:text-text-primary',
                    )}
                  >
                    VFX shots &amp; plates · {vfxRows.length}
                  </button>
                )}
                {tracks.length > 1 && (
                  <select
                    aria-label="Track"
                    value={track}
                    onChange={(e) => {
                      setTrack(e.target.value)
                      setCurrent(null)
                    }}
                    className="rounded border border-border bg-bg-secondary px-1.5 py-0.5 text-xs text-text-secondary"
                  >
                    <option value="all">All tracks</option>
                    {tracks.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {imp.opticals?.standard_framing && (
                <p className={cn('mt-1.5 text-[11px] text-text-tertiary', !tools && 'max-md:hidden')}>
                  {imp.opticals.standard_count.toLocaleString()} clips at the standard reframe ({imp.opticals.standard_framing}) aren&apos;t listed.
                </p>
              )}
        </div>}
        {imp && (
          <div className="ff-work-split ff-opt-split mt-2 flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
            <div className="min-w-0 lg:flex-1">
              <MarkPlayer
                ref={playerRef}
                onTime={(t) => followRef.current(t)}
                assetId={mediaAsset}
                versionId={mediaVersion}
                fps={fps}
                tc={tcOf}
                reels={imp?.reels?.map(r=>({at:secOf(r.frame), reel:r.reel}))}
                  reelTc={imp.reels?.length ? t => reelTimecode(recAt(t), imp) : undefined}
                marks={{ in: null, out: null }}
                onMarks={() => {}}
                noMarks
                ticks
                zoomable
                maxHeight="max-h-[34vh] lg:max-h-[calc(100vh-16rem)]"
                ranges={rows.map((o, i) => ({
                  id: String(i),
                  detail: [o.track, opticalSrc(o, fps)].filter(Boolean).join(' · '),
                  t_in: secOf(o.in),
                  t_out: secOf(o.out),
                  label: `${o.fx.map((f) => f.label).join(', ')}${o.clip ? ` · ${o.clip}` : ''}`,
                }))}
                picked={current === null ? null : String(current)}
                onPick={(id) => goTo(Number(id))}
                action={<span className="text-[11px] text-text-tertiary max-sm:hidden">↑/↓ optical to optical · double-click a row to play it · I/O its head and tail · ←/→ a frame · Space play · Enter quick look</span>}
              />
              {/* The same chunky timeline as the Cut list (fork): every shot,
                  zoomable, with dissolves and fades. */}
              <div className={cn(!tools && 'max-md:hidden')}>
              <CutTimeline reels={imp?.reels?.map(r=>({at:secOf(r.frame), reel:r.reel}))} fps={sourceBase?.fps || fps} tc={tcOf}
                cuts={cutSeconds}
                names={imp.cut_clips ?? []}
                picked={null}
                onPick={(i) => playerRef.current?.seek(cutSeconds[i] + 0.5 / fps)}
                onSeek={(t) => playerRef.current?.seek(t)}
                time={playerTime}
                duration={playerDuration}
                fx={timelineFx}
                controls={timelineCtl}
                focus={focus}
                lit={current !== null && rows[current] ? [secOf(rows[current].in), secOf(rows[current].out)] : null}
                hot={hot}
              />
              </div>
            </div>
            <WorkspaceDivider tool="opticals" />
            <div className="flex min-h-0 flex-1 flex-col lg:w-[520px] lg:flex-none">
              {imp.opticals?.names_only && (
                <p className="mt-1.5 text-[11px] text-amber-300">
                  This cut was imported before opticals were read: these are the effects its clips name, without settings; transitions all read as dissolves, and effects with no clip under them (keys, AniMattes) are missing. Import its AAF again for all of them.
                  {canEdit && (
                    <span className="mt-1 block">
                      <ImportAafButton
                        assetId={cutId ? older?.cut?.asset_id ?? assetId : assetId}
                        hasImport
                        versionId={cutId ? older?.cut?.version_id ?? undefined : undefined}
                        label="Import the AAF again"
                        onDone={() => void mutate()}
                      />
                    </span>
                  )}
                </p>
              )}
              {noOpticalsYet && (
                <p className="mt-3 text-sm text-text-tertiary">This cut&apos;s AAF was imported before opticals were read. Import it again to list them.</p>
              )}
              {!noOpticalsYet && rows.length === 0 && (
                <p className="mt-3 text-sm text-text-tertiary">{all.length ? 'None match.' : 'No opticals on the video tracks.'}</p>
              )}
              {rows.length > 0 && (
                <div
                  ref={listRef}
                  className="ff-dock-room mt-2 min-h-[8rem] flex-1 touch-pan-y overflow-y-auto overscroll-contain rounded-xl border border-border max-lg:min-h-[60dvh]"
                >
                  {rows.map((o, i) => (
                    <div
                      key={`${o.track}-${o.in}-${o.kind}-${i}`}
                      data-optical-row={i}
                      role="button"
                      tabIndex={-1}
                      onClick={() => goTo(i)}
                      onDoubleClick={() => playRow(i)}
                      title="Double-click to zoom the timeline to it and play it"
                      className={cn(
                        'flex w-full cursor-pointer select-none items-start gap-3 border-b border-border px-3 py-1.5 text-left text-sm outline-none last:border-b-0 focus:outline-none focus-visible:outline-none',
                        current === i ? 'bg-accent-muted' : 'hover:bg-bg-hover',
                        live.includes(i) && 'bg-accent-muted',
                      )}
                    >
                      <span className="mt-0.5 w-8 shrink-0 text-right text-xs text-text-tertiary">{i + 1}</span>
                      {mediaVersion && (
                        <VfxThumb
                          assetId={mediaAsset}
                          versionId={mediaVersion}
                          seconds={secOf(Math.round((o.in + o.out) / 2))}
                          className="h-10 w-[71px] shrink-0 max-sm:hidden"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          {/* Longplay timecode, the reel's under it (fork). */}
                          <span className="flex shrink-0 flex-col leading-tight">
                            <span className="font-mono text-xs text-text-primary">{timecode(o.in, fps)}</span>
                            {imp && imp.reels?.length > 0 && (
                              <span className="font-mono text-[11px] text-text-tertiary" title="Reel timecode">{reelTimecode(o.in, imp)}</span>
                            )}
                          </span>
                          {o.kind !== 'vfx' && <span className="text-[11px] text-text-tertiary">{o.track}</span>}
                          <span className="text-[11px] text-text-tertiary">{o.out - o.in}f</span>
                          <span
                            className={cn('min-w-[7rem] flex-1 truncate text-xs', o.kind === 'vfx' ? 'font-semibold text-fuchsia-200' : 'text-text-secondary', !o.clip && 'italic')}
                            title={o.clip || (o.kind === 'effect' ? 'An effect on filler: it works on the tracks below' : undefined)}
                          >
                            {opticalName(o)}
                          </span>
                          {info && opticalSrc(o, fps) && (
                            <span className="shrink-0 font-mono text-[11px] text-text-tertiary" title={`Source timecode${o.tape ? ` · ${o.tape}` : ''}`}>
                              {opticalSrc(o, fps)}
                            </span>
                          )}
                        </div>
                        <div className={cn('mt-1 flex gap-1', o.kind === 'vfx' ? 'flex-col items-start' : 'flex-wrap')}>
                          {o.fx.map((f, k) => (
                            <span key={k} className={cn('inline-flex items-center gap-1 rounded px-1.5 py-px text-[11px]', KIND_COLOR[o.kind])} title={f.name}>
                              <span className="font-medium">{f.label}</span>
                              {f.settings && <span className="opacity-80">{f.settings}</span>}
                              {f.keyframed && <KeyRound className="h-3 w-3" aria-label="Keyframed" />}
                            </span>
                          ))}
                        </div>
                      </div>
                      <button
                        type="button"
                        title="Quick look: play it, with handles"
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
                  <BackToPlayhead finder={{
              data: rows, rate: fps, count: rows.length,
              fields: i => { const r = rows[i]; return [r.track,r.clip,r.kind,opticalName(r),timecode(r.in,fps)] },
              target: i => `[data-optical-row="${i}"]`,
            }} listRef={listRef} selector={live.length ? `[data-optical-row="${live[0]}"]` : null} />
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {imp && look !== null && lookRow && (
        <ShotPreview
          assetId={mediaAsset}
          versionId={mediaVersion}
          shot={{
            key: `optical-${lookRow.track}-${lookRow.in}`,
            title: `${lookRow.fx.map((f) => f.label).join(', ')} · ${look + 1} of ${rows.length}`,
            subtitle: `${timecode(lookRow.in, fps)} · ${lookRow.track} · ${lookRow.out - lookRow.in}f${opticalName(lookRow) ? ` · ${opticalName(lookRow)}` : ''}`,
            start: shotSeconds(lookRow.in, imp, sourceBase),
            end: frameToSeconds(lookRow.out, imp, sourceBase),
            frames: lookRow.out - lookRow.in,
          }}
          fps={fps}
          origin={origin}
          offset={offset}
          handles={12}
          recordIn={lookRow.in}
          note={lookRow.fx.map((f) => [f.label, f.settings].filter(Boolean).join(': ')).join(' · ')}
          onPrev={look > 0 ? () => setLook(look - 1) : undefined}
          onNext={look < rows.length - 1 ? () => setLook(look + 1) : undefined}
          onClose={() => setLook(null)}
        />
      )}
    </div>
  )
}
