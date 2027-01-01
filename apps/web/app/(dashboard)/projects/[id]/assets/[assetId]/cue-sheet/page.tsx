'use client'

import { Turnover } from '@/components/editorial/turnover'
import { flagsForMusic } from '@/lib/turnover'
import { workspaceEnabled } from '@/lib/workspace-mode'
import { adjacentRow } from '@/lib/tracker-navigation'
import { useToolKeys } from '@/hooks/use-tool-keys'
import { Expand, ListPlus } from 'lucide-react'
import { TrackerPicture } from '@/components/editorial/workspace-player'
import type { MarkPlayerHandle } from '@/components/editorial/mark-player'

/**
 * A video's music cue sheet, editable (fork). Built from the AAF imported for
 * it; title, composer, publisher, PRO and licence are kept per piece of music
 * across the project, usage and notes per cue. Export as CSV, or print.
 */
import { clockNote, recordClock as placeCut } from '@/lib/record-clock'
import { RowGrip, RowHeight, onRowEdge, useRowHeights } from '@/lib/row-heights'
import { InfoTip } from '@/components/ui/info-tip'
import { ShareAsLink } from '@/components/editorial/share-as-link'
import { WorkspaceLoading } from '@/components/editorial/workspace-loading'
import * as React from 'react'
import { useToolValue } from '@/hooks/use-tool-value'
import { CutBadge } from '@/components/editorial/cut-badge'
import Link from 'next/link'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import { useWorkspacePref } from '@/hooks/use-workspace-pref'
import { useRowFocus } from '@/components/editorial/use-row-focus'
import { useSearchParams } from 'next/navigation'
import { ChangeBadge, TrackerFilters, CutPicker, NewerVideoBanner, OlderCutBanner, passesChange, useLiveCutRedirect, UsePairPicker, type ChangeFilter } from '@/components/editorial/cut-history'
import { changeFor } from '@/lib/edit-history'
import useSWR from 'swr'
import { AlertTriangle, Copy, Download, Eye, EyeOff, FileUp, Headphones, MoreHorizontal, Music, Play, Printer, ScanLine, Share2 } from 'lucide-react'
import { ContextMenuArea, DotsMenu, keepFieldMenu, MenuAction as ItemAction, MenuSeparator } from '@/components/shared/item-menu'
import { api, ApiError } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { ExportMenu } from '@/components/editorial/export-menu'
import { musicChecks } from '@/lib/cut-review'
import { MenuAction, MenuLink, ToolbarMenu, TrackerToolbar } from '@/components/editorial/tracker-toolbar'
import { MusicBrowser } from '@/components/editorial/music-browser'
import { MusicLibraryMenu } from '@/components/editorial/music-library-menu'
import { MusicBulkAdd, type BulkTarget } from '@/components/editorial/music-bulk-add'
import { putFile } from '@/lib/music-match'
import { exportAsset } from '@/lib/tracker-export'
import { ImportAafButton, TrackPicker } from '@/components/editorial/edit-import-controls'
import { PresenceBar } from '@/components/shared/presence-bar'
import { useCollab } from '@/lib/collab'
import {
  LICENCES,
  USAGES,
  downloadCueSheetCsv,
  cueCountLine,
  duration,
  editCue,
  frameToSeconds,
  recordFrameAt,
  hideMusic,
  timecode,
  useCueSheet,
  type Cue,
  type CueEdit,
  type CueSheet,
  reelTimecode,
} from '@/lib/cue-sheet'
import { cn } from '@/lib/utils'
import { CueWaveform, ListenButton, MusicStrip } from '@/components/editorial/music-strip'
import { AudioClock, useHear } from '@/lib/music-solo'
import { TrackerRows } from '@/components/editorial/tracker-rows'
import { BackToPlayhead } from '@/components/editorial/back-to-playhead'
import { usePlayheadRows } from '@/hooks/use-playhead-rows'
import { playheadKey, writePlayhead } from '@/lib/playhead'
import { ShotPreview } from '@/components/editorial/shot-preview'
import { VfxThumb } from '@/components/editorial/vfx-thumb'
import { shotSeconds, trackerEdge, useSourceBase } from '@/lib/vfx'
import { originOf, type ZoomOrigin } from '@/lib/zoom-origin'
import { SceneLookup } from '@/components/editorial/scene-lookup'
import { SongPreview, SongStrip } from '@/components/editorial/song-preview'
import { MusicFilesCell, stopLibraryMusic, type MusicSlot, type MusicFile } from '@/components/editorial/music-files'
import { ResizableTh, useTableColumns } from '@/lib/table-columns'

const CUE_COLUMNS = {
  cue: 64, title: 208, music: 156, composer: 152, publisher: 152, pro: 96, usage: 94, scene: 194,
  in: 120, out: 120, reel_in: 120, reel_out: 120, dur: 72, licence: 140, notes: 260,
} as const
type CueColumn = keyof typeof CUE_COLUMNS
const CUE_LABELS: Record<CueColumn, string> = {
  cue: 'Cue', title: 'Title', music: 'Temp / Master', composer: 'Composer', publisher: 'Publisher', pro: 'PRO', usage: 'Usage', scene: 'Scene',
  in: 'In', out: 'Out', reel_in: 'Reel TC in', reel_out: 'Reel TC out', dur: 'Dur.', licence: 'Licence', notes: 'Notes',
}
const CUE_TIPS: Partial<Record<CueColumn, string>> = {
  music: 'The music itself: the temp or WIP file in the cut, and the final master once it arrives. Uploaded here or linked; every use of this music shares them.',
  pro: 'Performing rights organisation that collects the royalties: ASCAP, BMI, SESAC, GMR, PRS, SOCAN…',
  usage: 'How the music is used: BI background instrumental, VV visual vocal, MT main title…',
  reel_in: 'Reel-hour timecode: each reel numbered from its own hour (reel 2 starts at 02:00:00:00), from the R1, R2… locators.',
  reel_out: 'Reel-hour timecode of the last frame’s end, as Out.',
  scene: 'What’s on screen while it plays. Grey text is from the cut’s continuity: click to keep it, or type your own.',
}

type Member = { user_id: string; role: string }

export default function CueSheetPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const { user, isSuperAdmin } = useAuthStore()
  const { data: asset } = useSWR<{ id: string; name: string; latest_version?: { id: string } | null }>(
    `/assets/${assetId}`,
    (k: string) => api.get<{ id: string; name: string; latest_version?: { id: string } | null }>(k),
  )
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const cutId = useSearchParams().get('cut')
  useLiveCutRedirect(projectId, cutId, 'cue-sheet')
  const canEdit = (role === 'owner' || role === 'editor') && !cutId
  // An older cut is all there is to load when one is open (fork).
  const { sheet: currentSheet, mutate, isLoading: loadingCurrent } = useCueSheet(cutId ? undefined : assetId)
  // Live: who else is here, and fetch again when anyone saves.
  const { people } = useCollab({ kind: 'music', projectId, assetId, enabled: !cutId, onChanged: () => void mutate() })
  const { data: older, isLoading: loadingOlder } = useSWR<CueSheet>(cutId ? `/edit-history/${cutId}/cues` : null, (k: string) => api.get<CueSheet>(k))
  const sheet = cutId ? older : currentSheet
  const isLoading = cutId ? loadingOlder : loadingCurrent
  const [changeFilter, setChangeFilter] = React.useState<ChangeFilter>(null)
  const changes = sheet?.changes
  const linkedRow = useSearchParams().get('focusRow')
  const [savedReel,saveReel] = useWorkspacePref<number>('cue:reel',0,999)
  const [override,setOverride] = React.useState<string|null>(null)
  const bypass = !!linkedRow && override !== linkedRow
  const reel = !bypass && savedReel && sheet?.cues?.some(r=>!r.hidden && r.reel===savedReel) ? savedReel : 'all'
  const setReel = (r:number|'all') => {
    if (bypass) setOverride(linkedRow)
    saveReel(r === 'all' ? 0 : r)
  }
  const cols = useTableColumns('ff:cue-sheet-columns', CUE_COLUMNS as Record<CueColumn, number>)
  // Rows dragged taller (fork), per cue, remembered in this browser.
  const rowH = useRowHeights(`ff:cue-rows:${assetId}`)
  const cueCols = cols.ordered(Object.keys(CUE_COLUMNS) as CueColumn[])
  const [error, setError] = React.useState<string | null>(null)
  const imp = sheet?.import ?? null
  const fps = imp?.fps || 24

  const save = async (cue: Cue, change: CueEdit) => {
    setError(null)
    try {
      const res = await editCue(assetId, cue.id, change)
      void mutate((cur) => (cur ? { ...cur, cues: res.cues } : cur), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save that change")
    }
  }

  // A cue's menu, on right-click and from its ⋯ (fork).
  const cueMenu = (c: Cue, i: number) => {
    const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => {})
    return (
      <>
        <ItemAction icon={Play} onSelect={() => { setPicked(c.id); openPreview(i) }}>Preview</ItemAction>
        {!cutId && (c.files?.temp || c.files?.master) && (
          <ItemAction icon={Headphones} onSelect={() => listenTo(c)}>Hear the music on its own</ItemAction>
        )}
        {canEdit && <ItemAction icon={Music} onSelect={() => setBulkOpen(true)}>Add music files…</ItemAction>}
        <MenuSeparator />
        <ItemAction icon={Copy} immediate onSelect={() => copy(c.title || c.source_name)}>Copy title</ItemAction>
        <ItemAction icon={Copy} immediate onSelect={() => copy(c.source_name)}>Copy the AAF’s name</ItemAction>
        {canEdit && (
          <>
            <MenuSeparator />
            {c.hidden ? (
              <ItemAction icon={Eye} onSelect={() => void save(c, { hidden: false })}>Show this cue</ItemAction>
            ) : (
              <ItemAction icon={EyeOff} onSelect={() => void save(c, { hidden: true })}>Hide this cue</ItemAction>
            )}
            <ItemAction icon={EyeOff} onSelect={() => void setMusicHidden(c.source_name, true)}>Hide all uses of this music</ItemAction>
          </>
        )}
      </>
    )
  }

  const setMusicHidden = async (source: string, hidden: boolean) => {
    setError(null)
    try {
      const next = await hideMusic(assetId, source, hidden)
      void mutate(next, { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't change that")
    }
  }

  const reels = imp ? Array.from(new Set(sheet!.cues.map((c) => c.reel))).sort((a, b) => a - b) : []
  // Each use of a piece of music has its own change (fork), paired with
  // the use it came from in the cut before.
  const changeOf = (c: Cue) => changeFor(changes, c.source_name, c.record_in)
  const [checksOnly,setChecksOnly]=React.useState(false)
  const checks=React.useMemo(()=>{
    const all=sheet?.cues??[]
    const counts=new Map<string,number>()
    for(const c of all)if(!c.hidden)counts.set(c.source_name,(counts.get(c.source_name)??0)+1)
    return new Map(all.map(c=>[c.id,musicChecks(c,counts.get(c.source_name)??0)]))
  },[sheet?.cues])
  const cues = (sheet?.cues ?? []).filter(
    (c) => !c.hidden && (!checksOnly || checks.get(c.id)) && (reel === 'all' || c.reel === reel) && passesChange(changeOf(c), changeFilter),
  )
  const hiddenCues = (sheet?.cues ?? []).filter((c) => c.hidden)
  const hiddenMusic = sheet?.hidden ?? []
  // Previews over the page (fork), with 5 s either side of the cue.
  const mediaAsset = cutId ? sheet?.cut?.asset_id ?? assetId : assetId
  const mediaVersion = cutId ? sheet?.cut?.version_id ?? undefined : sheet?.import?.newer_video_without_aaf ? sheet.import.version_id : asset?.latest_version?.id
  const [preview, setPreview] = React.useState<number | null>(null)
  // A cue heard on its own from its row (fork): which, and its clock.
  const [activeListen, setListen] = React.useState<{ id: string; clock: AudioClock; full?: false } | { id: string; clock: SongPreview; full: true } | null>(null)
  const full = activeListen?.full ? activeListen : null
  const audition = activeListen && cues.find(c => c.id === activeListen.id)
  const currentFile = full ? audition?.files?.[full.clock.slot] : undefined
  const listen = !audition || (full && (full.clock.asset !== assetId || currentFile?.name !== full.clock.file ||
    currentFile?.at !== full.clock.revision)) ? null : activeListen
  React.useEffect(() => () => listen?.clock.pause(), [listen])
  const [hear, setHear] = useHear()
  const listenTo = (c: { id: string; record_in: number; record_out: number }) => {
    stopLibraryMusic()
    monitor.current?.video()?.pause()
    if (listen?.id === c.id && !listen.full) {
      if (listen.clock.paused) listen.clock.play()
      else listen.clock.pause()
      return
    }
    listen?.clock.pause()
    const clock = new AudioClock((c.record_out - c.record_in) / (fps || 24))
    setListen({ id: c.id, clock })
    clock.play()
  }
  const [previewOrigin, setPreviewOrigin] = React.useState<ZoomOrigin>(null)
  const [picked, setPicked] = useToolValue<string | null>(mediaVersion ? 'picked:'+ mediaVersion : null, null)
  const sourceBase = useSourceBase(mediaAsset, mediaVersion, sheet?.import ?? null)

  // The universal playhead (fork): the rows at the shared frame, every
  // overlapping one, marked and kept in view; picking a row moves it there.
  const playListRef = React.useRef<HTMLDivElement>(null)
  const monitor = React.useRef<MarkPlayerHandle>(null)
  const entryFocus = useRowFocus(mediaVersion, playListRef, cues.map(c => c.id), setPicked)
  const playKey = playheadKey(mediaAsset, mediaVersion)
  const playOffset = imp?.frame_offset ?? 0
  const playRows = cues.map((r) => ({ in: r.record_in, out: r.record_out }))
  const { live: playLive, first: liveIndex, at: playAt, selector: playSelector } = usePlayheadRows({
    playKey,
    rows: playRows,
    focusId: entryFocus,
    monitor,
    frameAt: (t) => (imp ? recordFrameAt(t, imp, sourceBase, playOffset) : null),
    listRef: playListRef,
    rowSelector: (i) => `[data-cue-row="${i}"]`,
  })
  const playLiveKeys = new Set(playLive.map((i) => cues[i]?.id))
  /** A row picked on purpose: the playhead goes to its first frame, unless it's already in it. */
  const playTo = (r: { record_in: number; record_out: number }) => {
    if (!imp || (playAt !== null && playAt >= r.record_in && playAt < r.record_out)) return
    const f = sourceBase?.fps || fps
    const t = shotSeconds(r.record_in + playOffset, imp, sourceBase)
    monitor.current?.video()?.pause()
    monitor.current?.seek(t)
    writePlayhead(playKey, t, f)
  }
  // A double-click previews (the quick look), which leaves the playhead be:
  // so a click moves it only once it's clear it wasn't the first of two.
  const playTimer = React.useRef(0)
  React.useEffect(() => () => window.clearTimeout(playTimer.current), [playKey])
  const playToSoon = (r: { record_in: number; record_out: number }) => {
    window.clearTimeout(playTimer.current)
    playTimer.current = window.setTimeout(() => { playTimer.current = 0; playTo(r) }, 280)
  }
  function startSong(c:Cue,slot:MusicSlot,file:MusicFile,compare=false) {
    stopLibraryMusic()
    keepPlayhead()
    monitor.current?.video()?.pause()
    if(listen?.id===c.id&&listen.full&&listen.clock.slot===slot&&listen.clock.file===file.name&&listen.clock.revision===file.at){
      void listen.clock.toggle()
      return
    }
    const previous = compare && listen?.full && listen.id===c.id ? listen.clock : null
    const offset = previous?.position ?? 0
    const resume = previous?.playing ?? true
    listen?.clock.pause()
    const clock=new SongPreview(assetId,c.source_name,slot,file.name,file.at)
    setListen({id:c.id,clock,full:true})
    void clock.toggle(offset,resume)
  }
  const otherSlot = full?.clock.slot === 'temp' ? 'master' : 'temp'
  const otherFile = audition?.files?.[otherSlot]
  const keepPlayhead = () => {
    window.clearTimeout(playTimer.current)
    playTimer.current = 0
  }
  const selectedIndex = cues.findIndex(r => r.id === picked)
  const quickIndex = selectedIndex >= 0 ? selectedIndex : liveIndex ?? -1
  const waveCue = cues[quickIndex]
  const pickCue = (index: number) => {
    const row = cues[index]
    if (!row || !imp) return
    keepPlayhead()
    setPicked(row.id)
    listen?.clock.pause()
    monitor.current?.video()?.pause()
    const t = shotSeconds(row.record_in + playOffset, imp, sourceBase)
    monitor.current?.seek(t)
    writePlayhead(playKey, t, sourceBase?.fps || fps)
    // Keep transport controls and horizontal scroll fixed while revealing the cue.
    const list = playListRef.current
    const rowEl = list?.querySelector('[data-cue-row="' + index + '"]')
    if (list && rowEl) {
      const box = list.getBoundingClientRect()
      const top = box.top + list.clientTop + (list.querySelector('thead')?.offsetHeight ?? 0)
      const bottom = box.top + list.clientTop + list.clientHeight
      const rect = rowEl.getBoundingClientRect()
      if (rect.top < top || rect.height > bottom - top) list.scrollTop += rect.top - top
      else if (rect.bottom > bottom) list.scrollTop += rect.bottom - bottom
    }
  }
  const goEdge = (last: boolean) => {
    const player = monitor.current
    if (!imp || !player) return
    const target = trackerEdge(cues, cues[selectedIndex], player.time(), last, imp, sourceBase, playOffset)
    if (!target) return
    keepPlayhead()
    listen?.clock.pause()
    setPicked(target.row.id)
    player.video()?.pause()
    player.seek(target.time)
  }
  useToolKeys({
    zoomIn: () => monitor.current?.zoomBar(1),
    zoomOut: () => monitor.current?.zoomBar(-1),
    zoomWhole: () => monitor.current?.zoomBar(0),
    edge: goEdge,
    enabled: !!mediaVersion && preview === null,
    toggle: () => {
      listen?.clock.pause()
      if (playTimer.current && selectedIndex >= 0) {
        keepPlayhead()
        playTo(cues[selectedIndex])
      }
      monitor.current?.toggle()
    },
  })
  const waveTime = React.useCallback((rec: number) => imp ? frameToSeconds(rec + playOffset, imp, sourceBase) : 0, [imp, sourceBase, playOffset])
  React.useEffect(() => {
    const video = monitor.current?.video()
    if (!listen || !video) return
    const stop = () => { listen.clock.pause(); setListen(null) }
    video.addEventListener('play', stop)
    return () => video.removeEventListener('play', stop)
  }, [listen, mediaVersion])
  // A record frame's time on the video (fork): where the music strip and
  // the music heard on its own put each piece.
  const secOfRec = React.useCallback((rec: number) => (imp ? frameToSeconds(rec, imp, sourceBase) : 0), [imp, sourceBase])
  React.useEffect(() => {
    if (!picked) return
    function onDown(e: MouseEvent) {
      const t = e.target as HTMLElement
      if (t.closest('[data-workspace-tabs], .ff-monitor, [data-audition-strip], [data-cue-row], [role="dialog"], [role="menu"], [role="listbox"]')) return
      setPicked(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [picked, setPicked])
  const openPreview = (i: number, from?: Element | null) => {
    keepPlayhead()
    listen?.clock.pause()
    setPreviewOrigin(originOf(from ?? document.querySelector(`[data-cue-row="${i}"]`)))
    setPreview(i)
  }
  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (preview !== null || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable || t.closest('[role="dialog"], [role="menu"]')) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!imp || !monitor.current) return
        const at = recordFrameAt(monitor.current.time(), imp, sourceBase, playOffset)
        const j = adjacentRow(cues, r => [r.record_in, r.record_out], quickIndex, at, e.key === 'ArrowDown' ? 1 : -1)
        e.preventDefault()
        pickCue(j)
      } else if (e.key === 'Escape') setPicked(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })
  const [musicView, setMusicView] = React.useState('Cue Sheet')
  const previewCue = preview !== null ? cues[preview] : undefined
  // Many music files at once, matched to this cut's music by name (fork).
  const [bulkOpen, setBulkOpen] = React.useState(false)
  const bulkTargets: BulkTarget[] = []
  for (const c of sheet?.cues ?? []) {
    if (bulkTargets.some((t) => t.id === c.source_name)) continue
    bulkTargets.push({
      id: c.source_name,
      label: c.title && c.title !== c.source_name ? `${c.title} (${c.source_name})` : c.source_name,
      names: [c.source_name, c.title].filter(Boolean),
      has: { temp: c.files?.temp?.name, master: c.files?.master?.name },
    })
  }
  bulkTargets.sort((a, b) => a.label.localeCompare(b.label))
  const uploadMusic = async (source: string | null, f: File, slot: 'temp' | 'master', onProgress: (p: number) => void) => {
    if (!source) return
    const start = await api.post<{ upload_url: string; key: string }>(`/assets/${assetId}/cue-sheet/music-file/upload`, {
      source_name: source,
      slot,
      file_name: f.name,
      content_type: f.type || 'application/octet-stream',
      file_size: f.size,
    })
    await putFile(start.upload_url, f, onProgress)
    await api.put(`/assets/${assetId}/cue-sheet/music-file`, { source_name: source, slot, key: start.key, name: f.name, size: f.size, type: f.type })
  }
  // What has been typed before, offered as you type (composer, publisher, PRO).
  const known = (field: 'composer' | 'publisher' | 'pro') =>
    Array.from(new Set((sheet?.cues ?? []).map((c) => c[field].trim()).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b),
    )

  const views = workspaceEnabled() && !cutId && (
    <nav aria-label="Music views" className="mx-3 mt-2 flex w-fit shrink-0 rounded-lg bg-bg-secondary p-1 text-xs print:hidden">
      {['Cue Sheet','Project Music','Browse Library'].map(view=><button key={view} aria-pressed={view===musicView}
        className="rounded-md px-3 py-1.5 text-text-secondary hover:bg-bg-hover aria-pressed:bg-accent-muted aria-pressed:text-text-primary"
        onClick={()=>{listen?.clock.pause();stopLibraryMusic();setMusicView(view);if(view==='Cue Sheet')void mutate()}}>{view}</button>)}
    </nav>
  )
  if(views && musicView !== 'Cue Sheet')return <div className="absolute inset-0 flex flex-col">
    {views}
    <MusicBrowser key={projectId+musicView} project={projectId} asset={assetId} shared={musicView==='Project Music'} />
  </div>
  return (
    <div className="ff-cue-sheet absolute inset-0 flex flex-col overflow-y-auto bg-bg-primary print:static print:block">
      {views}
      <div className="ff-work-table flex h-full min-h-0 w-full flex-col px-3 py-2 sm:px-4 print:block">
        <TrackerToolbar
          title="Music cue sheet"
          people={<PresenceBar people={people} />}
          primary={
            imp && !cutId ? (
              <>
                {canEdit && cues.some((c) => !c.hidden && !c.scene && c.scene_hint) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    title="Fill each empty scene description from the cut’s continuity (what you’ve typed stays)"
                    onClick={async () => {
                      await api.post(`/assets/${assetId}/cues/fill-scenes`, {})
                      void mutate()
                    }}
                  >
                    <ListPlus className="hidden" /> Fill scenes
                  </Button>
                )}
                {canEdit && (
                  <Button variant="secondary" size="sm" title="Drop the composer’s tracks and needle drops: each finds its music by name" onClick={() => setBulkOpen(true)}>
                    <Music className="mr-1.5 h-3.5 w-3.5" /> Add music files
                  </Button>
                )}
                <MusicLibraryMenu projectId={projectId} assetId={assetId} canEdit={canEdit} onFilled={() => void mutate()} />
                <MusicBulkAdd
                  open={bulkOpen}
                  onOpenChange={setBulkOpen}
                  targets={bulkTargets}
                  upload={uploadMusic}
                  onDone={() => void mutate()}
                  where="this cut’s music"
                />
              </>
            ) : undefined
          }
        >
          {canEdit && (
            <ToolbarMenu label="AAF" icon={<FileUp className="h-3.5 w-3.5" />}>
              <ImportAafButton assetId={assetId} hasImport={!!imp} onDone={(s) => void mutate(s, { revalidate: false })} />
              {imp && <TrackPicker assetId={assetId} imp={imp} onDone={(s) => void mutate(s, { revalidate: false })} />}
              {imp && <MenuLink href={`/projects/${projectId}/assets/${assetId}/sync`} icon={<ScanLine className="h-4 w-4" />} hint="Every cut, and picture sync">Cut list</MenuLink>}
            </ToolbarMenu>
          )}
          <div className="ff-tool-actions ml-auto">
            {!!cues.length && <Turnover project={projectId} area="Music" column="Composer"
              cut={[(cutId && sheet?.cut?.version_name) || asset?.name || assetId, imp?.version_number ? "v" + imp?.version_number : ""].filter(Boolean).join(" · ")}
              build={() => cues.map((r, i) => ({
                id: r.id, title: [r.cue_number, r.title || r.source_name].filter(Boolean).join(' · ') || 'Untitled cue',
                group: r.composer || 'Unassigned', status: r.license_status || 'Rights unknown',
                start: timecode(r.record_in, fps), end: timecode(r.record_out, fps),
                detail: [r.publisher, r.files?.temp?.name, r.files?.master?.name, r.notes].filter(Boolean).join(' · '),
                flags: flagsForMusic(r.license_status, cutId ? undefined : !!r.files?.master),
                locate: imp ? () => pickCue(i) : undefined,
              }))}/>}
            <InfoTip label="About this tool">Every piece of music on the tracks you pick, as a cue under the picture, split at reel breaks. Title, composer, publisher, PRO and licence apply to every use of that music in this project. Usage and notes are for the one cue. Fades come from the AAF&apos;s dissolves.</InfoTip>
            {imp && (
              <ToolbarMenu label="Share & export" icon={<Share2 className="h-3.5 w-3.5" />}>
                {(role === 'owner' || role === 'editor') && (
                  <ShareAsLink projectId={projectId} assetId={assetId} cutName={asset?.name} tab="include_music" extra={{ allow_cut: true }} />
                )}
                <MenuAction icon={<Download className="h-4 w-4" />} onClick={() => downloadCueSheetCsv(asset?.name ?? 'cue-sheet', { import: imp, cues })}>CSV</MenuAction>
                {!cutId && <ExportMenu inline run={(format, thumbs) => exportAsset(assetId, 'music', format, thumbs)} />}
                <MenuAction icon={<Printer className="h-4 w-4" />} onClick={() => window.print()}>Print / PDF</MenuAction>
              </ToolbarMenu>
            )}
          </div>
        </TrackerToolbar>
        <h1 className="hidden text-lg font-semibold text-black print:block">Music cue sheet</h1>
        <div className="ff-work-context">
        <CutBadge
          className="min-w-0 max-w-full"
          projectId={projectId}
          assetId={assetId}
          name={cutId ? sheet?.cut?.version_name || sheet?.cut?.asset_name || asset?.name : asset?.name}
          history={label => <CutPicker label={label} projectId={projectId} assetId={assetId} page="cue-sheet" selected={cutId} canEdit={role === 'owner' || role === 'editor'} />}
          aaf={imp?.sequence_name}
              note={imp ? clockNote(placeCut(imp, sourceBase), sourceBase) : null}
          older={!!cutId}
        />
        <p className="text-xs text-text-tertiary">
          {imp && (
            <>
              {cueCountLine(sheet!.cues, cues, fps, checksOnly || reel !== 'all' || changeFilter !== null)}
              <button type="button" className="ml-2 rounded border border-border px-2 py-1 aria-pressed:bg-accent-muted aria-pressed:text-accent"
                aria-pressed={checksOnly} onClick={()=>setChecksOnly(v=>!v)}>Check music</button>
              {checksOnly&&<span className="ml-2">Repeated uses, master or rights details to check</span>}
              {reel !== 'all' && ` (reel ${reel})`}
            </>
          )}
        </p>

        </div>
        {error && <p className="mt-3 text-sm text-status-error print:hidden">{error}</p>}
        {cutId && sheet?.cut && <OlderCutBanner cut={sheet.cut} currentHref={`/projects/${projectId}/assets/${assetId}/cue-sheet`} canEdit={role === 'owner' || role === 'editor'} />}
        {!cutId && <NewerVideoBanner imp={sheet?.import} />}
        {!imp && isLoading && <WorkspaceLoading layout="table" />}
        {!imp && !isLoading && (
          <div className="mt-10 rounded-xl border border-dashed border-border p-10 text-center text-sm text-text-tertiary">
            No cue sheet yet. Export an AAF from Avid for this cut (File › Export › AAF, link to media) and import it here.
            Locators named R1, R2… on the timeline set the reels.
          </div>
        )}

        <TrackerPicture player={monitor} assetId={mediaAsset} versionId={imp ? mediaVersion : undefined}
          paused={preview !== null} fps={sourceBase?.fps || fps}
          entryKind="cue"
          reels={imp?.reels?.map(r=>({at:frameToSeconds(r.frame + playOffset, imp!, sourceBase), reel:r.reel}))}
                  reelTc={imp?.reels?.length ? t => reelTimecode(recordFrameAt(t, imp, sourceBase, playOffset), imp) : undefined}
          tc={(t) => imp ? timecode(recordFrameAt(t, imp, sourceBase, playOffset), fps) : ''}
          picked={picked ?? cues[liveIndex ?? -1]?.id ?? null}
          onEdge={goEdge}
          focusRow={picked}
          zoomKey="cue"
          action={
            <button type="button" aria-label="Quick Look" disabled={quickIndex < 0}
              title={quickIndex < 0 ? 'Select a cue to open Quick Look' : 'Open this cue in a larger player (or double-click its row)'}
              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium text-text-primary hover:bg-bg-hover disabled:opacity-50"
              onClick={e => openPreview(quickIndex, e.currentTarget)}>
              <Expand size={14} /> <span>Quick Look</span>
            </button>
          }
          waveform={cutId || listen ? undefined : (from, length) => waveCue && (selectedIndex >= 0 || waveCue.files?.temp || waveCue.files?.master)
            ? <CueWaveform key={waveCue.id} assetId={assetId} cueId={waveCue.id} secOf={waveTime} view={{from, length}} />
            : <span className="flex h-full items-center justify-center text-[11px] text-text-tertiary">Select a cue to see its waveform</span>}
          ranges={imp ? cues.map(r => ({
            id: r.id, label: [r.cue_number, r.title || r.source_name].filter(Boolean).join(' · '), detail: r.composer,
            t_in: frameToSeconds(r.record_in + playOffset, imp, sourceBase),
            t_out: frameToSeconds(r.record_out + playOffset, imp, sourceBase),
          })) : []}
          onPick={id => pickCue(cues.findIndex(r => r.id === id))} />
        {listen && audition && (
          <section aria-label="Music audition" data-audition-strip=""
            className="mt-1 min-w-0 rounded-lg border border-border bg-bg-secondary px-3 py-2 text-xs print:hidden">
            {listen.full ? (
              <SongStrip key={JSON.stringify([audition.id, listen.clock.slot, listen.clock.file, listen.clock.revision])}
                song={listen.clock} cueId={cutId ? null : audition.id} compare={otherFile && !otherFile.link ? () => startSong(audition, otherSlot, otherFile, true) : undefined}
                close={() => { listen.clock.pause(); setListen(null) }} />
            ) : (
              <>
                <div className="mb-1 flex items-center gap-3">
                  <strong>Edited cue</strong>
                  <span className="min-w-0 flex-1 truncate">{audition.cue_number} · {audition.title || audition.source_name}</span>
                  <ListenButton clock={listen.clock} onStart={() => listenTo(audition)} label="Play or pause edited cue" />
                  <button type="button" onClick={() => { listen.clock.pause(); setListen(null) }}>Close</button>
                </div>
                <MusicStrip key={audition.id} assetId={assetId} cueId={audition.id} clock={listen.clock}
                  secOf={rec => (rec - audition.record_in) / fps}
                  view={{ from: 0, length: (audition.record_out - audition.record_in) / fps }}
                  hear={hear === 'raw' ? 'raw' : 'music'} onHear={setHear} muted={false} noCut />
              </>
            )}
          </section>
        )}
        <div className="ff-work-filters">
        {imp && (
          <TrackerFilters projectId={projectId} compare={sheet?.compare} canEdit={role === 'owner' || role === 'editor'}
            reels={reels} reel={reel} onReel={setReel}
            changes={changes} fps={fps} noun={['cue', 'cues']} filter={changeFilter} onFilter={setChangeFilter} listHref={`/projects/${projectId}/assets/${assetId}/changes`} />
        )}
        {imp && (
          <>
            {(['composer', 'publisher', 'pro'] as const).map((f) => (
              <datalist key={f} id={`ff-cue-${f}`}>
                {known(f).map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
            ))}
          </>
        )}

        </div>
        {imp && (
          <div ref={playListRef} className="ff-dock-room ff-work-scroll mt-2 flex-1 overflow-auto overscroll-contain rounded-lg border border-border print:overflow-visible">
            <table className="min-w-full table-fixed border-collapse text-sm" style={{ width: cols.total + 116 }}>
              <colgroup>
                <col style={{ width: 116 }} />
                {cueCols.map((k) => (
                  <col key={k} style={{ width: cols.widths[k] }} />
                ))}
              </colgroup>
              <thead className="sticky top-0 z-10 print:static">
                <tr className="bg-bg-secondary text-left text-[11px] uppercase tracking-wider text-text-tertiary">
                  <th className="print:hidden" />
                  {cueCols.map((k) => (
                    <ResizableTh
                      key={k}
                      width={cols.widths[k]}
                      onResize={(px, done) => cols.setWidth(k, px, done)}
                      onReset={() => cols.reset(k)}
                      reorder={{ id: k, onMove: (from, to, side) => cols.move(Object.keys(CUE_COLUMNS), from, to, side) }}
                    >
                      <span title={CUE_TIPS[k]}>{CUE_LABELS[k]}</span>
                    </ResizableTh>
                  ))}
                </tr>
              </thead>
              <tbody>
                <TrackerRows rows={cues} list={playListRef} selector="tr[data-cue-row]" estimate={62}
                  pinned={(c, i) => c.id === picked || listen?.id === c.id || playLiveKeys.has(c.id) || playSelector === `[data-cue-row="${i}"]`}
                  anchor={(c, i, height) => <tr key={c.id} data-cue-row={i} data-collab-row={c.id} aria-hidden="true" style={{ height: rowH.get(c.id) ?? height }}><td className="p-0" /></tr>}>
                  {(c, i) => (
                  <React.Fragment key={c.id}>
                  <ContextMenuArea items={cueMenu(c, i)}>
                  <tr
                    onContextMenuCapture={keepFieldMenu}
                    style={rowH.get(c.id) ? { height: rowH.get(c.id)! } : undefined}
                    data-cue-row={i}
                    data-current={picked === c.id || playLiveKeys.has(c.id) ? '' : undefined}
                    data-collab-row={c.id}
                    onClick={(e) => {
                      const t = e.target as HTMLElement
                      if (t.closest('button, a')) return
                      if (!t.closest('input, textarea, select')) {
                        ;(document.activeElement as HTMLElement | null)?.blur?.()
                        if (e.detail === 1) playToSoon(c)
                        else keepPlayhead()
                      }
                      setPicked(c.id)
                    }}
                    onDoubleClick={(e) => {
                      const t = e.target as HTMLElement
                      keepPlayhead()
                      // A double-click on the row's edge resets its height (fork).
                      if (onRowEdge()) return
                      if (!t.closest('input, textarea, select, button, a')) openPreview(i)
                    }}
                    className={cn(
                      'border-t border-border align-top outline-none hover:bg-white/[0.04]',
                    )}
                  >
                    <td className="relative px-1 py-2 print:hidden">
                      <RowGrip width={cols.total + 80} onChange={(px, done) => rowH.set(c.id, px, done)} />
                      <div className="flex items-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            setPicked(c.id)
                            openPreview(i, e.currentTarget)
                          }}
                          title="Preview this cue, 5 s either side in Quick Look"
                          aria-label={`Preview cue ${c.cue_number}`}
                          className="group relative block aspect-video w-20 overflow-hidden rounded-md bg-black/40"
                        >
                          {imp && (
                            <VfxThumb
                              assetId={mediaAsset}
                              versionId={mediaVersion}
                              seconds={c.thumb_t ?? Math.min(frameToSeconds(c.record_out, imp, sourceBase), frameToSeconds(c.record_in, imp, sourceBase) + 1)}
                              className="h-full w-full"
                            />
                          )}
                          <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/40">
                            <Play className="h-4 w-4 text-white opacity-0 drop-shadow group-hover:opacity-100" />
                          </span>
                        </button>
                        {/* Hear it on its own (fork): the music as the cut plays it. */}
                        {!cutId && (c.files?.temp || c.files?.master) && (
                          <ListenButton
                            clock={listen?.id === c.id && !listen.full ? listen.clock : null}
                            onStart={() => listenTo(c)}
                            label={`Hear ${c.cue_number}'s music on its own`}
                          />
                        )}
                        <DotsMenu items={cueMenu(c, i)}>
                          <button
                            type="button"
                            aria-label={`${c.cue_number} menu`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
                          >
                            <MoreHorizontal className="h-3.5 w-3.5" />
                          </button>
                        </DotsMenu>
                      </div>
                    </td>
                    {(() => {
                      // By column, then in the order they were dragged into (fork).
                      const cells: Record<CueColumn, React.ReactNode> = {
                        cue: (
                      <td key="cue" className="px-3 py-2 font-mono text-xs text-text-secondary">{c.cue_number}</td>
                      ),
                        title: (
                      <td key="title" className="px-1 py-1" data-collab-col="title">
                        <Cell value={c.title} disabled={!canEdit} onSave={(v) => save(c, { title: v })} />
                        <div className="flex items-center gap-1 px-2 text-[11px] text-text-tertiary" title={c.source_name}>
                          {c.needs_review && <AlertTriangle className="h-3 w-3 shrink-0 text-status-warning" aria-label="Needs a real name" />}
                          <span className="truncate">{c.source_name}</span>
                          {checksOnly&&<span className="text-amber-300">{checks.get(c.id)}</span>}
                          <ChangeBadge change={changeOf(c)} />
                          {canEdit && <UsePairPicker changes={changes} name={c.source_name} recordIn={c.record_in} fps={fps} onSaved={() => void mutate()} />}
                        </div>
                      </td>
                      ),
                        music: (
                      <td key="music" className="py-1">
                        <MusicFilesCell assetId={assetId} source={c.source_name} audition={{
                          song:listen?.id===c.id&&listen.full?listen.clock:undefined,
                          start:(slot,file)=>startSong(c,slot,file),
                        }} files={c.files} canEdit={canEdit} onChanged={() => void mutate()} />
                      </td>
                      ),
                        composer: (
                      <td key="composer" className="px-1 py-1" data-collab-col="composer"><Cell value={c.composer} list="ff-cue-composer" disabled={!canEdit} onSave={(v) => save(c, { composer: v })} /></td>
                      ),
                        publisher: (
                      <td key="publisher" className="px-1 py-1" data-collab-col="publisher"><Cell value={c.publisher} list="ff-cue-publisher" disabled={!canEdit} onSave={(v) => save(c, { publisher: v })} /></td>
                      ),
                        pro: (
                      <td key="pro" className="px-1 py-1" data-collab-col="pro"><Cell value={c.pro} list="ff-cue-pro" placeholder="e.g. ASCAP" disabled={!canEdit} onSave={(v) => save(c, { pro: v })} /></td>
                      ),
                        usage: (
                      <td key="usage" className="px-1 py-1" data-collab-col="usage">
                        <Pick value={c.usage} options={USAGES.map(([v, l]) => [v, v || l, l])} disabled={!canEdit} onSave={(v) => save(c, { usage: v })} />
                      </td>
                      ),
                        scene: (
                      <td key="scene" className="px-1 py-1" data-collab-col="scene">
                        <div className="flex items-start gap-0.5">
                          <div className="min-w-0 flex-1">
                            <Cell wrap value={c.scene} placeholder={c.scene_hint || 'Scene description'} disabled={!canEdit} onSave={(v) => save(c, { scene: v })} />
                          </div>
                          {canEdit && (
                            <SceneLookup projectId={projectId} assetId={assetId} initial={c.scene || c.scene_hint} onPick={(v) => save(c, { scene: v })} className="mt-0.5 shrink-0" />
                          )}
                        </div>
                        {canEdit && !c.scene && c.scene_hint && (
                          <button type="button" onClick={() => save(c, { scene: c.scene_hint })} className="px-2 text-[10px] text-accent hover:underline print:hidden">
                            Use this
                          </button>
                        )}
                      </td>
                      ),
                        in: (
                      <td key="in" className="px-3 py-2 font-mono text-xs text-text-secondary">{timecode(c.record_in, fps)}</td>
                      ),
                        out: (
                      <td key="out" className="px-3 py-2 font-mono text-xs text-text-secondary">{timecode(c.record_out, fps)}</td>
                      ),
                        reel_in: (
                      <td key="reel_in" className="px-3 py-2 font-mono text-xs text-text-secondary">{reelTimecode(c.record_in, imp)}</td>
                      ),
                        reel_out: (
                      <td key="reel_out" className="px-3 py-2 font-mono text-xs text-text-secondary">{reelTimecode(c.record_out, imp)}</td>
                      ),
                        dur: (
                      <td key="dur" className="px-3 py-2 font-mono text-xs text-text-secondary">{duration(c.record_out - c.record_in, fps)}</td>
                      ),
                        licence: (
                      <td key="licence" className="px-1 py-1" data-collab-col="license">
                        <Pick value={c.license_status} options={LICENCES.map((v) => [v, v || '—', v || '—'])} disabled={!canEdit} onSave={(v) => save(c, { license_status: v })} />
                      </td>
                      ),
                        notes: (
                      <td key="notes" className="px-1 py-1" data-collab-col="notes"><Cell value={c.notes} disabled={!canEdit} onSave={(v) => save(c, { notes: v })} /></td>
                      ),
                      }
                      return <RowHeight.Provider value={rowH.get(c.id)}>{cueCols.map((k) => cells[k])}</RowHeight.Provider>
                    })()}
                  </tr>
                  </ContextMenuArea>
                  </React.Fragment>
                )}
              </TrackerRows>
            </tbody>
            </table>
            <BackToPlayhead finder={{
              data: cues, rate: fps, count: cues.length,
              fields: i => { const r = cues[i]; return [r.cue_number,timecode(r.record_in,fps),timecode(r.record_out,fps),r.title,r.source_name,r.composer,r.publisher,r.scene,r.scene_hint,r.notes] },
              target: i => `[data-cue-row="${i}"]`,
            }} listRef={playListRef} selector={playSelector} />
          </div>
        )}
        {imp && canEdit && (hiddenCues.length > 0 || hiddenMusic.length > 0) && (
          <details className="mt-2 max-h-[25dvh] shrink-0 overflow-auto rounded-xl border border-border bg-bg-secondary/40 px-4 py-3 print:hidden">
            <summary className="cursor-pointer text-sm text-text-secondary">
              Hidden ({hiddenCues.length + hiddenMusic.length})
            </summary>
            <ul className="mt-3 space-y-1">
              {hiddenMusic.map((name) => (
                <li key={`m-${name}`} className="flex items-center gap-3 text-sm">
                  <span className="min-w-0 flex-1 truncate text-text-primary" title={name}>{name}</span>
                  <span className="text-xs text-text-tertiary">every use, all cuts</span>
                  <button type="button" onClick={() => setMusicHidden(name, false)} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                    <Eye className="h-3.5 w-3.5" /> Show
                  </button>
                </li>
              ))}
              {hiddenCues.map((c) => (
                <li key={c.id} className="flex items-center gap-3 text-sm">
                  <span className="min-w-0 flex-1 truncate text-text-primary" title={c.source_name}>{c.title || c.source_name}</span>
                  <span className="font-mono text-xs text-text-tertiary">{timecode(c.record_in, fps)}</span>
                  <button type="button" onClick={() => save(c, { hidden: false })} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                    <Eye className="h-3.5 w-3.5" /> Show
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}

      </div>
      {previewCue && imp && (
        <ShotPreview
          assetId={mediaAsset}
          versionId={mediaVersion}
          fps={placeCut(imp, sourceBase).rate}
          pad={5}
          recordIn={previewCue.record_in}
          onPickFrame={canEdit && !cutId ? (t) => void save(previewCue, { thumb_t: Number(t.toFixed(3)) }) : undefined}
          pickLabel="Use as the cue’s thumbnail"
          offset={imp.frame_offset ?? 0}
          simple
          note="Cue · 5 s either side"
          section={{
            label: `${previewCue.cue_number} · ${((previewCue.record_out - previewCue.record_in) / (fps || 24)).toFixed(1)} s under picture`,
            fadeIn: (previewCue.fade_in ?? 0) / (fps || 24),
            fadeOut: (previewCue.fade_out ?? 0) / (fps || 24),
          }}
          origin={previewOrigin}
          shot={{
            key: previewCue.id,
            title: `${previewCue.cue_number} ${previewCue.title || previewCue.source_name}`,
            subtitle: [previewCue.composer, `${timecode(previewCue.record_in, fps)} · ${duration(previewCue.record_out - previewCue.record_in, fps)}`]
              .filter(Boolean)
              .join(' · '),
            start: shotSeconds(previewCue.record_in, imp, sourceBase),
            end: frameToSeconds(previewCue.record_out, imp, sourceBase),
          }}
          music={cutId ? undefined : { assetId, cueId: previewCue.id, secOf: secOfRec }}
          onPrev={preview! > 0 ? () => setPreview(preview! - 1) : undefined}
          onNext={preview! < cues.length - 1 ? () => setPreview(preview! + 1) : undefined}
          onClose={() => {
            if (preview !== null && cues[preview]) setPicked(cues[preview].id)
            setPreview(null)
          }}
        />
      )}
    </div>
  )
}

/** An inline text field that saves when it loses focus (or on Enter). */
function Cell({
  value,
  placeholder,
  list,
  disabled,
  onSave,
  wrap = false,
}: {
  value: string
  placeholder?: string
  /** A <datalist> id: earlier values offered while typing. */
  list?: string
  disabled?: boolean
  onSave: (v: string) => void
  /** Long text that wraps onto more lines (fork): the scene. */
  wrap?: boolean
}) {
  const [draft, setDraft] = React.useState(value)
  const [seen, setSeen] = React.useState(value)
  if (value !== seen) {
    setSeen(value)
    setDraft(value)
  }
  // A row dragged taller (fork): the text wraps and fills it.
  const tall = React.useContext(RowHeight)
  if (disabled) return <div className="whitespace-pre-wrap break-words px-2 py-1 text-sm text-text-primary">{value || <span className="text-text-tertiary">—</span>}</div>
  if (wrap || tall) {
    return (
      <textarea
        value={draft}
        placeholder={placeholder}
        rows={tall ? undefined : Math.min(8, Math.max(1, Math.ceil(draft.length / 38)))}
        style={tall ? { height: Math.max(28, tall - 10) } : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft.trim() !== value) onSave(draft.trim())
        }}
        onKeyDown={(e) => {
          // Enter saves; Shift-Enter starts a new line.
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            ;(e.target as HTMLTextAreaElement).blur()
          }
          if (e.key === 'Escape') {
            setDraft(value)
            ;(e.target as HTMLTextAreaElement).blur()
          }
        }}
        className="block w-full resize-none rounded-md border border-transparent bg-transparent px-2 py-1 text-sm leading-snug text-text-primary outline-none placeholder:text-text-tertiary/60 hover:border-border focus:border-accent focus:bg-bg-secondary"
      />
    )
  }
  return (
    <input
      value={draft}
      placeholder={placeholder}
      list={list}
      autoComplete="off"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft.trim() !== value) onSave(draft.trim())
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setDraft(value)
          ;(e.target as HTMLInputElement).blur()
        }
      }}
      className="w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-sm text-text-primary outline-none placeholder:text-text-tertiary/60 hover:border-border focus:border-accent focus:bg-bg-secondary"
    />
  )
}

function Pick({
  value,
  options,
  disabled,
  onSave,
}: {
  value: string
  options: string[][]
  disabled?: boolean
  onSave: (v: string) => void
}) {
  if (disabled) return <div className="px-2 py-1 text-sm text-text-primary">{value || '—'}</div>
  return (
    <select
      value={value}
      onChange={(e) => onSave(e.target.value)}
      className="w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm text-text-primary outline-none hover:border-border focus:border-accent"
    >
      {options.map(([v, short, long]) => (
        <option key={v} value={v} title={long}>
          {short}
        </option>
      ))}
    </select>
  )
}
