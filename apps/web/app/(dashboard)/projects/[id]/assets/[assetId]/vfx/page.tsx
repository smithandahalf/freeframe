'use client'

import { Turnover } from '@/components/editorial/turnover'
import { flagsForVfx } from '@/lib/turnover'
import { adjacentRow } from '@/lib/tracker-navigation'
import { useToolKeys } from '@/hooks/use-tool-keys'
import { Expand } from 'lucide-react'
import { TrackerPicture } from '@/components/editorial/workspace-player'
import type { MarkPlayerHandle } from '@/components/editorial/mark-player'

/**
 * A cut's VFX list, editable (fork). The shots and where they are come from
 * the AAF's label track; description, status, vendor, due date and notes are
 * kept per shot ID for the whole project, so a shot recut in two places, or
 * carried into the next cut, keeps them.
 */
import { clockNote, recordClock as placeCut } from '@/lib/record-clock'
import { InfoTip } from '@/components/ui/info-tip'
import { ShareAsLink } from '@/components/editorial/share-as-link'
import { WorkspaceLoading } from '@/components/editorial/workspace-loading'
import * as React from 'react'
import { useToolValue } from '@/hooks/use-tool-value'
import { CutBadge } from '@/components/editorial/cut-badge'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import { useWorkspacePref } from '@/hooks/use-workspace-pref'
import { useRowFocus } from '@/components/editorial/use-row-focus'
import { useSearchParams } from 'next/navigation'
import useSWR from 'swr'
import * as Popover from '@radix-ui/react-popover'
import { Check, Clapperboard, Columns3, Copy, Download, Eye, EyeOff, FileUp, Film, Play, Plus, Printer, Scissors, Share2, Tag, Trash2 } from 'lucide-react'
import { ContextMenuArea, keepFieldMenu, MenuAction as ItemAction, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, menuContentClass, menuItemClass } from '@/components/shared/item-menu'
import { api, ApiError } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { ExportMenu } from '@/components/editorial/export-menu'
import { MenuAction, ToolbarMenu, TrackerToolbar } from '@/components/editorial/tracker-toolbar'
import { AvidMarkersButton } from '@/components/editorial/avid-markers-button'
import { exportAsset } from '@/lib/tracker-export'
import { ImportAafButton, TrackPicker } from '@/components/editorial/edit-import-controls'
import { RowGrip, RowHeight, onRowEdge, useRowHeights } from '@/lib/row-heights'
import { shotStartup, type ShotStartup } from '@/lib/shot-startup'
import { TrackerRows } from '@/components/editorial/tracker-rows'
import { VfxThumb } from '@/components/editorial/vfx-thumb'
import { frameToSeconds, recordClock, recordFrameAt, timecode, reelTimecode } from '@/lib/cue-sheet'
import { FALLBACK_FPS } from '@/lib/frame-rate'
import {
  VFX_STATUSES, downloadVfxCsv, editVfxShot, setVfxSettings, shotFrames, shotSeconds, trackerEdge, statusStyle, useVfx,
  type VfxCustomColumn, type VfxEdit, type VfxShot,
} from '@/lib/vfx'
import { BackToPlayhead } from '@/components/editorial/back-to-playhead'
import { usePlayheadRows } from '@/hooks/use-playhead-rows'
import { playheadKey } from '@/lib/playhead'
import { ShotPreview } from '@/components/editorial/shot-preview'
import { originOf, type ZoomOrigin } from '@/lib/zoom-origin'
import { useSourceBase } from '@/lib/vfx'
import { PictureSync } from '@/components/editorial/sync-check'
import { PreviewPrep, PreviewProgress } from '@/components/editorial/vfx-previews'
import { PullsDialog } from '@/components/editorial/pulls-dialog'
import { PresenceBar } from '@/components/shared/presence-bar'
import { useCollab } from '@/lib/collab'
import { ChangeBadge, TrackerFilters, CutPicker, NewerVideoBanner, OlderCutBanner, passesChange, useLiveCutRedirect, UsePairPicker, type ChangeFilter } from '@/components/editorial/cut-history'
import { changeFor } from '@/lib/edit-history'
import type { VfxList } from '@/lib/vfx'
import { cn } from '@/lib/utils'
import { ResizableTh, useTableColumns } from '@/lib/table-columns'
import { LatestDelivery, VfxDeliveries } from '@/components/editorial/vfx-deliveries'
import { byShot, useDeliveries } from '@/lib/vfx-deliveries'

const VFX_COLUMNS = {
  still: 96, shot: 138, description: 194, status: 138, vendor: 130, due: 144, in: 110, reel_tc: 110, frames: 104, source: 176, pull: 160, notes: 190,
} as const
type VfxColumn = keyof typeof VFX_COLUMNS
const VFX_LABELS: Record<VfxColumn, string> = {
  still: 'Still', shot: 'Shot', description: 'Description', status: 'Status', vendor: 'Vendor', due: 'Due',
  in: 'In', reel_tc: 'Reel TC', frames: 'Frames', source: 'Source', pull: 'Pull (with handles)', notes: 'Notes',
}
/** Off until someone turns them on. */
const HIDDEN_BY_DEFAULT: string[] = ['pull']
const HIDDEN_KEY = 'ff:vfx-hidden-cols'
const CUSTOM_WIDTH = 200
const PLAY_W = 76

type Member = { user_id: string; role: string }
type AssetInfo = { id: string; name: string; latest_version?: { id: string } | null }

function readHidden(): string[] {
  try {
    const raw = localStorage.getItem(HIDDEN_KEY)
    return raw ? (JSON.parse(raw) as string[]) : HIDDEN_BY_DEFAULT
  } catch {
    return HIDDEN_BY_DEFAULT
  }
}

export default function VfxPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const { user, isSuperAdmin } = useAuthStore()
  const { data: asset } = useSWR<AssetInfo>(`/assets/${assetId}`, (k: string) => api.get<AssetInfo>(k))
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const cutId = useSearchParams().get('cut')
  useLiveCutRedirect(projectId, cutId, 'vfx')
  const canEdit = (role === 'owner' || role === 'editor') && !cutId
  // An older cut is all there is to load when one is open (fork).
  const { list: currentList, mutate, isLoading: loadingCurrent } = useVfx(cutId ? undefined : assetId)
  const { data: older, isLoading: loadingOlder, mutate: mutateOlder } = useSWR<VfxList>(cutId ? `/edit-history/${cutId}/vfx` : null, (k: string) => api.get<VfxList>(k))
  const list = cutId ? older : currentList
  const isLoading = cutId ? loadingOlder : loadingCurrent
  // Stills and playback come from the cut's own video and version.
  const mediaAsset = cutId ? older?.cut?.asset_id ?? assetId : assetId
  const mediaVersion = cutId ? older?.cut?.version_id ?? undefined : list?.import?.newer_video_without_aaf ? list.import.version_id : asset?.latest_version?.id
  const [changeFilter, setChangeFilter] = React.useState<ChangeFilter>(null)
  const changes = list?.changes
  const linkedRow = useSearchParams().get('focusRow')
  const [savedReel,saveReel] = useWorkspacePref<number>('vfx:reel',0,999)
  const [override,setOverride] = React.useState<string|null>(null)
  const bypass = !!linkedRow && override !== linkedRow
  const reel = !bypass && savedReel && list?.shots?.some(r=>!r.hidden && r.reel===savedReel) ? savedReel : 'all'
  const setReel = (r:number|'all') => {
    if (bypass) { setOverride(linkedRow); saveStatus(0) }
    saveReel(r === 'all' ? 0 : r)
  }
  const custom = React.useMemo(() => list?.columns ?? [], [list?.columns])
  const defaults = React.useMemo(() => {
    const d: Record<string, number> = { ...VFX_COLUMNS }
    for (const c of custom) d[`x_${c.key}`] = CUSTOM_WIDTH
    return d
  }, [custom])
  const cols = useTableColumns<string>('ff:vfx-columns', defaults)
  const [hiddenCols, setHiddenCols] = React.useState<string[]>(() =>
    typeof window === 'undefined' ? HIDDEN_BY_DEFAULT : readHidden(),
  )
  const [savedStatus,saveStatus] = useWorkspacePref<number>('vfx:status',0,VFX_STATUSES.length)
  const choice = VFX_STATUSES[savedStatus-1]?.value
  const status = !bypass && choice !== undefined && list?.shots.some(s=>!s.hidden && (reel === 'all' || s.reel === reel) && s.status===choice) ? choice : 'all'
  const setStatus = (value:string) => {
    if (bypass) { setOverride(linkedRow); saveReel(0) }
    saveStatus(VFX_STATUSES.findIndex(s=>s.value===value)+1)
  }
  const [showHidden, setShowHidden] = React.useState(false)
  const [preview, setPreview] = React.useState<number | null>(null)
  const [previewOrigin, setPreviewOrigin] = React.useState<ZoomOrigin>(null)
  // A row picked by clicking it (outside its fields). Space controls the monitor.
  const [picked, setPicked] = useToolValue<string | null>(mediaVersion ? 'picked:'+ mediaVersion : null, null)
  // The picture's own start timecode, as the viewer uses it (fork).
  const sourceBase = useSourceBase(mediaAsset, mediaVersion, list?.import ?? null)
  // Merely following a shot, including a link from Review, never starts it.
  const [selection, setSelection] = React.useState<{ key: string; version: string | undefined; serial: number } | null>(null)
  const serial = React.useRef(0)
  const [startup, setStartup] = React.useState<{ mini?: ShotStartup; quick?: ShotStartup }>({})
  const showQuick = (i: number) => {
    const quick = shotStartup()
    setStartup(old => ({ ...old, quick }))
    setPreview(i)
  }
  const openPreview = (i: number, from?: Element | null) => {
    keepPlayhead()
    monitor.current?.video()?.pause()
    setSelection(null)
    setPreviewOrigin(originOf(from ?? document.querySelector(`[data-shot-row="${i}"]`)))
    showQuick(i)
  }
  const [error, setError] = React.useState<string | null>(null)
  const [pullsOpen, setPullsOpen] = React.useState(false)
  // Comps delivered for the shots (fork), checked against this cut.
  const [deliveriesOpen, setDeliveriesOpen] = React.useState(false)
  const [reviewing, setReviewing] = React.useState<string | null>(null)
  const { list: deliveries, mutate: mutateDeliveries } = useDeliveries(projectId, cutId ? null : assetId)
  const deliveriesByShot = React.useMemo(() => byShot(deliveries?.deliveries), [deliveries])
  // Live: who else is here, and fetch again when anyone saves.
  const { people } = useCollab({ kind: 'vfx', projectId, assetId, enabled: !cutId, onChanged: () => void mutate() })
  const imp = list?.import ?? null
  // The AAF's frames at the picture's exact rate (fork): 23.976 where the
  // AAF says "24"; true 24 stays 24.
  const fps = imp ? recordClock(imp, sourceBase).rate : FALLBACK_FPS
  const defaultHandles = list?.handles ?? 8

  const toggleColumn = (key: string) => {
    const next = hiddenCols.includes(key) ? hiddenCols.filter((k) => k !== key) : [...hiddenCols, key]
    setHiddenCols(next)
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next))
    } catch {
      // not remembered
    }
  }

  const save = async (shot: VfxShot, change: VfxEdit) => {
    setError(null)
    // Every row with this shot ID shows the change at once.
    void mutate(
      (cur) =>
        cur && {
          ...cur,
          shots: cur.shots.map((s) =>
            s.shot_id === shot.shot_id
              ? {
                  ...s,
                  ...change,
                  handles: change.handles === undefined ? s.handles : change.handles < 0 ? null : change.handles,
                  extra: change.extra ? { ...(s.extra ?? {}), ...change.extra } : s.extra,
                }
              : s,
          ),
        },
      { revalidate: false },
    )
    try {
      await editVfxShot(projectId, shot.shot_id, change)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save that change")
      void mutate()
    }
  }

  // Picture sync for this cut (frames the picture runs late).
  // An older cut keeps its own sync (it has its own picture).
  const saveOffset = async (frames: number) => {
    if (cutId) {
      void mutateOlder((cur) => (cur && cur.import ? { ...cur, import: { ...cur.import, frame_offset: frames } } : cur), { revalidate: false })
      try {
        await api.put(`/edit-history/${cutId}/frame-offset`, { frames })
      } catch (err) {
        setError(err instanceof ApiError ? err.message : "Couldn't save picture sync")
      }
      return
    }
    void mutate((cur) => (cur && cur.import ? { ...cur, import: { ...cur.import, frame_offset: frames } } : cur), { revalidate: false })
    try {
      await api.put(`/assets/${assetId}/frame-offset`, { frames })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save picture sync")
    }
  }

  // Hide or show one place a shot is cut in, in this cut only.
  // A row's right-click menu (fork).
  const rowMenu = (s: VfxShot, i: number) => {
    const newest = deliveriesByShot.get(s.shot_id)?.[0]
    const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => {})
    return (
      <>
        <ItemAction icon={Play} onSelect={() => { setPicked(s.key); openPreview(i) }}>Preview</ItemAction>
        {newest && <ItemAction icon={Film} onSelect={() => setReviewing(newest.id)}>Review newest comp</ItemAction>}
        <ItemAction icon={Clapperboard} onSelect={() => setDeliveriesOpen(true)}>Deliveries…</ItemAction>
        {canEdit && (
          <MenuSub>
            <MenuSubTrigger className={menuItemClass}>
              <Tag className="h-3.5 w-3.5 text-text-tertiary" /> Status
            </MenuSubTrigger>
            <MenuSubContent className={menuContentClass} sideOffset={4}>
              {VFX_STATUSES.map((o) => (
                <ItemAction key={o.value || 'none'} icon={s.status === o.value ? Check : Tag} onSelect={() => void save(s, { status: o.value })}>
                  {o.label}
                </ItemAction>
              ))}
            </MenuSubContent>
          </MenuSub>
        )}
        <MenuSeparator />
        <ItemAction icon={Copy} immediate onSelect={() => copy(s.shot_id)}>Copy shot ID</ItemAction>
        <ItemAction icon={Copy} immediate onSelect={() => copy(`${s.shot_id}\t${timecode(s.record_in, fps)}\t${timecode(s.record_out, fps)}`)}>
          Copy ID and timecodes
        </ItemAction>
        {canEdit && (
          <>
            <MenuSeparator />
            {s.hidden ? (
              <ItemAction icon={Eye} onSelect={() => void (s.hidden_everywhere ? save(s, { hidden: false }) : hideHere(s, false))}>Show again</ItemAction>
            ) : (
              <>
                <ItemAction icon={EyeOff} onSelect={() => void hideHere(s, true)}>Hide this one</ItemAction>
                <ItemAction icon={EyeOff} onSelect={() => void save(s, { hidden: true })}>Hide everywhere it’s cut in</ItemAction>
              </>
            )}
          </>
        )}
      </>
    )
  }

  const hideHere = async (shot: VfxShot, hidden: boolean) => {
    setError(null)
    void mutate(
      (cur) => cur && { ...cur, shots: cur.shots.map((x) => (x.key === shot.key ? { ...x, hidden } : x)) },
      { revalidate: false },
    )
    try {
      await api.put(`/assets/${assetId}/vfx-hidden`, { record_in: shot.record_in, hidden })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't change that")
      void mutate()
    }
  }

  const saveSettings = async (change: { columns?: VfxCustomColumn[]; handles?: number }) => {
    setError(null)
    void mutate((cur) => cur && { ...cur, ...change }, { revalidate: false })
    try {
      await setVfxSettings(projectId, change)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save that change")
      void mutate()
    }
  }

  const all = list?.shots ?? []
  const hiddenCount = all.filter((s) => s.hidden).length
  const visibleShots = all.filter((s) => !s.hidden)
  const shots = (showHidden ? all.filter((s) => s.hidden) : visibleShots).filter(
    (s) =>
      (reel === 'all' || s.reel === reel) &&
      (status === 'all' || s.status === status) &&
      passesChange(changeFor(changes, s.shot_id, s.record_in), changeFilter),
  )

  // The universal playhead (fork): the rows at the shared frame, every
  // overlapping one, marked and kept in view; picking a row moves it there.
  const playListRef = React.useRef<HTMLDivElement>(null)
  const monitor = React.useRef<MarkPlayerHandle>(null)
  const entryFocus = useRowFocus(mediaVersion, playListRef, shots.map(s => s.key), setPicked)
  const playKey = playheadKey(mediaAsset, mediaVersion)
  const playOffset = imp?.frame_offset ?? 0
  const playRows = shots.map((r) => ({ in: r.record_in, out: r.record_out }))
  const { live: playLive, first: liveIndex, selector: playSelector } = usePlayheadRows({
    playKey,
    rows: playRows,
    focusId: entryFocus,
    monitor,
    frameAt: (t) => (imp ? recordFrameAt(t, imp, sourceBase, playOffset) : null),
    listRef: playListRef,
    rowSelector: (i) => `[data-shot-row="${i}"]`,
  })
  const playLiveKeys = new Set(playLive.map((i) => shots[i]?.key))
  const selectedIndex = shots.findIndex(r => r.key === picked)
  const inlineIndex = selection && selection.version === mediaVersion && selection.key === picked && preview === null && reviewing === null ? selectedIndex : -1
  const inline = shots[inlineIndex]
  const quickIndex = selectedIndex >= 0 ? selectedIndex : liveIndex ?? -1
  const playTimer = React.useRef(0)
  const pending = React.useRef<VfxShot | null>(null)
  const keepPlayhead = () => {
    window.clearTimeout(playTimer.current)
    playTimer.current = 0
    pending.current = null
  }
  const leaveShot = () => {
    keepPlayhead()
    monitor.current?.video()?.pause()
    setSelection(null)
    setPicked(null)
  }
  const selectShot = (row: VfxShot, reveal = false, clicked?: number) => {
    keepPlayhead()
    const i = shots.findIndex(s => s.key === row.key)
    if (!imp || i < 0) return
    const mini = shotStartup(clicked)
    setStartup(old => ({ ...old, mini }))
    setPicked(row.key)
    setSelection({key:row.key, version:mediaVersion, serial:++serial.current})
    // Reveal in the table only. scrollIntoView also pans the outer page
    // (and a wide table horizontally), moving the controls under the cursor.
    const list = playListRef.current
    if (reveal && list) {
      const rowEl = list.querySelector('[data-shot-row="' + i + '"]')
      if (!rowEl) return
      const box = list.getBoundingClientRect()
      const top = box.top + list.clientTop + (list.querySelector('thead')?.offsetHeight ?? 0)
      const bottom = box.top + list.clientTop + list.clientHeight
      const rect = rowEl.getBoundingClientRect()
      if (rect.top < top || rect.height > bottom - top) list.scrollTop += rect.top - top
      else if (rect.bottom > bottom) list.scrollTop += rect.bottom - bottom
    }
  }
  React.useEffect(() => () => window.clearTimeout(playTimer.current), [playKey])
  React.useEffect(() => {
    if (selection && inlineIndex < 0) leaveShot()
    if (pending.current && (reviewing !== null || !shots.some(s => s.key === pending.current?.key))) keepPlayhead()
  })
  // Preserve double-click to expand without starting two players.
  const playToSoon = (row: VfxShot, clicked: number) => {
    keepPlayhead()
    monitor.current?.video()?.pause()
    pending.current = row
    playTimer.current = window.setTimeout(() => selectShot(row, false, clicked), 280)
  }
  const goEdge = (last: boolean) => {
    const player = monitor.current
    if (!imp || !player) return
    const target = trackerEdge(shots, pending.current ?? shots[selectedIndex], player.time(), last, imp, sourceBase, playOffset)
    if (!target) return
    keepPlayhead()
    setPicked(target.row.key)
    player.video()?.pause()
    player.seek(target.time)
  }
  useToolKeys({
    zoomIn: () => monitor.current?.zoomBar(1),
    zoomOut: () => monitor.current?.zoomBar(-1),
    zoomWhole: () => monitor.current?.zoomBar(0),
    edge: goEdge,
    enabled: !!mediaVersion && !inline && preview === null && reviewing === null,
    toggle: () => {
      if (pending.current) selectShot(pending.current)
      else monitor.current?.toggle()
    },
  })
  const reels = Array.from(new Set(all.map((s) => s.reel))).sort((a, b) => a - b)
  const vendors = Array.from(new Set(all.map((s) => s.vendor.trim()).filter(Boolean))).sort()
  const counts = VFX_STATUSES.map((st) => ({ ...st, n: visibleShots.filter((s) => s.status === st.value).length }))

  const allCols: string[] = [
    ...(Object.keys(VFX_COLUMNS) as VfxColumn[]).filter((k) => !hiddenCols.includes(k)),
    ...custom.map((c) => `x_${c.key}`).filter((k) => !hiddenCols.includes(k)),
  ]
  // In the order they were dragged into (fork).
  const shown: string[] = cols.ordered(allCols)
  const tableWidth = PLAY_W + shown.reduce((a, k) => a + (cols.widths[k] ?? CUSTOM_WIDTH), 0)
  // Rows dragged taller (fork), per shot, remembered in this browser.
  const rowH = useRowHeights(`ff:vfx-rows:${assetId}`)
  const label = (k: string) =>
    k.startsWith('x_') ? custom.find((c) => `x_${c.key}` === k)?.label ?? k : VFX_LABELS[k as VfxColumn]

  const previewShot = preview !== null ? shots[preview] : undefined

  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (inline || reviewing !== null || preview !== null || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable || t.closest('[role="dialog"], [role="menu"]')) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!imp || !monitor.current) return
        const at = recordFrameAt(monitor.current.time(), imp, sourceBase, playOffset)
        const j = adjacentRow(shots, r => [r.record_in, r.record_out], quickIndex, at, e.key === 'ArrowDown' ? 1 : -1)
        e.preventDefault()
        if (shots[j]) selectShot(shots[j], true)
      } else if (e.key === 'Escape') setPicked(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  const cell = (s: VfxShot, k: string) => {
    const at = frameToSeconds(s.record_in, imp!, sourceBase)
    const st = statusStyle(s.status)
    const fr = shotFrames(s, defaultHandles)
    switch (k) {
      case 'still':
        return (
          <td key={k} className="px-3 py-2">
            <button
              type="button"
              className="block w-full"
              onClick={(e) => {
                setPicked(s.key)
                openPreview(shots.indexOf(s), e.currentTarget)
              }}
              title="Preview this shot"
            >
              <VfxThumb
                assetId={mediaAsset}
                versionId={mediaVersion}
                seconds={Math.min(frameToSeconds(s.record_out, imp!, sourceBase), at + 0.5)}
                className="aspect-video w-full"
              />
            </button>
          </td>
        )
      case 'shot':
        return (
          <td key={k} className="px-3 py-2">
            <div className="font-mono text-[13px] text-text-primary">{s.shot_id}</div>
            <div className="flex items-center gap-1.5 text-[11px] text-text-tertiary">
              Reel {s.reel} <ChangeBadge change={changeFor(changes, s.shot_id, s.record_in)} />
              {canEdit && <UsePairPicker changes={changes} name={s.shot_id} recordIn={s.record_in} fps={fps} onSaved={() => void mutate()} />}
            </div>
          </td>
        )
      case 'description':
        return (
          <td key={k} className="px-1 py-1">
            <Field value={s.description} disabled={!canEdit} onSave={(v) => save(s, { description: v })} />
          </td>
        )
      case 'status':
        return (
          <td key={k} className="px-1 py-1.5">
            {canEdit ? (
              <select
                value={s.status}
                onChange={(e) => save(s, { status: e.target.value })}
                className={cn('rounded-full border-0 px-2.5 py-1 text-xs outline-none', st.className)}
              >
                {VFX_STATUSES.map((o) => (
                  <option key={o.value || 'none'} value={o.value} className="bg-bg-secondary text-text-primary no-underline">
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <span className={cn('rounded-full px-2.5 py-1 text-xs', st.className)}>{st.label}</span>
            )}
            <LatestDelivery versions={deliveriesByShot.get(s.shot_id)} onOpen={(d) => setReviewing(d.id)} />
          </td>
        )
      case 'vendor':
        return (
          <td key={k} className="px-1 py-1">
            <Field value={s.vendor} list="ff-vfx-vendor" disabled={!canEdit} onSave={(v) => save(s, { vendor: v })} />
          </td>
        )
      case 'due':
        return (
          <td key={k} className="px-1 py-1">
            {canEdit ? (
              <input
                type="date"
                value={s.due_date}
                onChange={(e) => save(s, { due_date: e.target.value })}
                className="w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-sm text-text-primary outline-none [color-scheme:dark] hover:border-border focus:border-accent"
              />
            ) : (
              <div className="px-2 py-1 text-sm">{s.due_date || '—'}</div>
            )}
          </td>
        )
      case 'in':
        return (
          <td key={k} className="px-3 py-2 font-mono text-xs text-text-secondary">
            {timecode(s.record_in, fps)}
            <div className="text-[11px] text-text-tertiary">{timecode(s.record_out, fps)}</div>
          </td>
        )
      case 'reel_tc':
        // Reel-hour timecode (fork): each reel from its own hour.
        return (
          <td key={k} className="px-3 py-2 font-mono text-xs text-text-secondary" title="Reel-hour timecode: each reel numbered from its own hour (reel 2 starts at 02:00:00:00)">
            {reelTimecode(s.record_in, imp!)}
            <div className="text-[11px] text-text-tertiary">{reelTimecode(s.record_out, imp!)}</div>
          </td>
        )
      case 'frames':
        return (
          <td key={k} className="px-3 py-2" title={`${fr.cut} cut frames + ${fr.handles} handles each side = ${fr.total} to pull`}>
            <div className="font-mono text-[13px] text-text-primary">
              {fr.total}
              <span className="ml-1 text-[11px] text-text-tertiary">total</span>
            </div>
            <div className="flex items-center gap-1 font-mono text-[11px] text-text-tertiary">
              {fr.cut} +
              {canEdit ? (
                <HandlesInput value={s.handles ?? null} fallback={defaultHandles} onSave={(v) => save(s, { handles: v ?? -1 })} />
              ) : (
                <span className={cn(fr.custom && 'text-amber-300')}>{fr.handles}</span>
              )}
              ×2
            </div>
          </td>
        )
      case 'source': {
        const src = s.source
        return (
          <td key={k} className="px-3 py-2 text-xs">
            {!list?.has_picture ? (
              <span className="text-text-tertiary" title="Import an AAF with its video tracks (V1 and up) to see each shot's source">—</span>
            ) : !src || src.missing ? (
              <span className="text-amber-300" title="No clip with source timecode under this label on the tracks chosen for pulls">No Source Information</span>
            ) : (
              <>
                <div className="truncate font-mono text-text-primary" title={src.clip}>{src.clip}</div>
                <div className="font-mono text-[11px] text-text-tertiary">{src.src_in_tc} – {src.src_out_tc}</div>
                <div className="mt-0.5 flex flex-wrap gap-1">
                  {src.plates > 1 && <span className="rounded bg-sky-500/15 px-1 text-[10px] text-sky-300">{src.plates} plates</span>}
                  {src.recut && <span className="rounded bg-violet-500/15 px-1 text-[10px] text-violet-300" title="Pieces of one clip, recut inside the shot: pulled as one plate covering them all">{src.pieces} pieces joined</span>}
                  {src.speed && <span className="rounded bg-amber-500/15 px-1 text-[10px] text-amber-300">speed</span>}
                  {src.short && <span className="rounded bg-red-500/15 px-1 text-[10px] text-red-300" title="The media ends before the handles do">short handles</span>}
                </div>
              </>
            )}
          </td>
        )
      }
      case 'pull':
        return (
          <td key={k} className="px-3 py-2 font-mono text-xs text-text-secondary">
            {timecode(s.record_in - fr.handles, fps)}
            <div className="text-[11px] text-text-tertiary">{timecode(s.record_out + fr.handles, fps)}</div>
          </td>
        )
      case 'notes':
        return (
          <td key={k} className="px-1 py-1">
            <Field value={s.notes} disabled={!canEdit} onSave={(v) => save(s, { notes: v })} />
          </td>
        )
      default: {
        const key = k.slice(2)
        return (
          <td key={k} className="px-1 py-1">
            <Field
              value={s.extra?.[key] ?? ''}
              disabled={!canEdit}
              onSave={(v) => save(s, { extra: { [key]: v } })}
            />
          </td>
        )
      }
    }
  }

  return (
    <div className="ff-cue-sheet absolute inset-0 flex flex-col overflow-y-auto bg-bg-primary print:static print:block">
      <PullsDialog open={pullsOpen} onOpenChange={setPullsOpen} assetId={assetId} shots={list?.shots ?? []} />
      <VfxDeliveries
        projectId={projectId}
        list={deliveries}
        mutate={() => void mutateDeliveries()}
        open={deliveriesOpen}
        onOpenChange={setDeliveriesOpen}
        reviewing={reviewing}
        onReview={setReviewing}
        cut={imp && !cutId ? { assetId: mediaAsset, versionId: mediaVersion, imp, sourceBase, offset: imp.frame_offset ?? 0 } : null}
        canEdit={canEdit}
        onShotStatus={() => void mutate()}
      />
      <div className="ff-work-table flex h-full min-h-0 w-full flex-col px-3 py-2 sm:px-4 print:block">
        <TrackerToolbar
          title="VFX shots"
          people={<PresenceBar people={people} />}
          primary={
            imp && !cutId ? (
              <>
                <Button variant="secondary" size="sm" onClick={() => setPullsOpen(true)} title="Source frames for each shot, as an EDL or pull list">
                  <Scissors className="mr-1.5 h-3.5 w-3.5" /> Pulls
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setDeliveriesOpen(true)} title="Comps the vendor sent: upload, check and review them">
                  <Clapperboard className="mr-1.5 h-3.5 w-3.5" /> Deliveries
                  {deliveries?.deliveries.some((d) => !d.shot_id) && <span className="ml-1.5 h-1.5 w-1.5 rounded-full bg-amber-400" />}
                </Button>
              </>
            ) : undefined
          }
        >
          {imp && (
            <ColumnsMenu
              builtIn={(Object.keys(VFX_COLUMNS) as VfxColumn[]).map((k) => ({ key: k, label: VFX_LABELS[k] }))}
              custom={custom}
              hidden={hiddenCols}
              canEdit={canEdit}
              handles={defaultHandles}
              onToggle={toggleColumn}
              onColumns={(columns) => void saveSettings({ columns })}
              onHandles={(handles) => void saveSettings({ handles })}
            />
          )}
          {canEdit && (
            <ToolbarMenu label="AAF" icon={<FileUp className="h-3.5 w-3.5" />}>
              <ImportAafButton assetId={assetId} hasImport={!!imp} onDone={() => void mutate()} />
              {imp && <TrackPicker assetId={assetId} imp={imp} onDone={() => void mutate()} />}
            </ToolbarMenu>
          )}
          <div className="ff-tool-actions ml-auto">
            {!!shots.length && <Turnover project={projectId} area="VFX" column="Vendor"
              cut={[(cutId && list?.cut?.version_name) || asset?.name || assetId, imp?.version_number ? "v" + imp?.version_number : ""].filter(Boolean).join(" · ")}
              build={() => shots.map(r => ({
                id: r.key, title: r.shot_id, group: r.vendor || 'Unassigned', status: r.status || 'Not started',
                start: timecode(r.record_in, fps), end: timecode(r.record_out, fps),
                detail: [r.description, r.notes].filter(Boolean).join(' · '),
                flags: flagsForVfx(r.status, r.vendor), locate: () => selectShot(r, true),
              }))}/>}
            <InfoTip label="About this tool">Every VFX ID (SubCap) on the tracks you pick, where it&apos;s cut in, with its handles. Details belong to the shot ID: every place it&apos;s cut in shows them, and so will the next cut&apos;s import. Hidden shots stay out of the viewer&apos;s VFX tab and the CSV.
              <OpeningTimes {...startup} />
            </InfoTip>
            {imp && (
              <ToolbarMenu label="Share & export" icon={<Share2 className="h-3.5 w-3.5" />}>
                {(role === 'owner' || role === 'editor') && (
                  <ShareAsLink projectId={projectId} assetId={assetId} cutName={asset?.name} tab="include_vfx" />
                )}
                <MenuAction icon={<Download className="h-4 w-4" />} onClick={() => downloadVfxCsv(asset?.name ?? 'vfx', { ...list!, shots })}>CSV</MenuAction>
                {!cutId && <ExportMenu inline run={(format, thumbs) => exportAsset(assetId, 'vfx', format, thumbs)} />}
                {!cutId && <AvidMarkersButton assetId={assetId} name={asset?.name} />}
                <MenuAction icon={<Printer className="h-4 w-4" />} onClick={() => window.print()}>Print / PDF</MenuAction>
              </ToolbarMenu>
            )}
          </div>
        </TrackerToolbar>
        <h1 className="hidden text-lg font-semibold text-black print:block">VFX shots</h1>

        <div className="ff-work-context">
        <CutBadge
          className="min-w-0 max-w-full"
          projectId={projectId}
          assetId={assetId}
          name={cutId ? list?.cut?.version_name || list?.cut?.asset_name || asset?.name : asset?.name}
          history={label => <CutPicker label={label} projectId={projectId} assetId={assetId} page="vfx" selected={cutId} canEdit={role === 'owner' || role === 'editor'} />}
          aaf={imp?.sequence_name}
          sync={imp && (<PictureSync
              // Found on the worker as soon as the AAF is matched with its video.
              key={mediaVersion ?? 'newest'}
              syncUrl={cutId ? `/edit-history/${cutId}/picture-sync` : `/assets/${assetId}/picture-sync`}
              offset={imp.frame_offset ?? null}
              canEdit={cutId ? role === 'owner' || role === 'editor' : canEdit}
              onSave={saveOffset}
              onFound={() => void (cutId ? mutateOlder() : mutate())}
            />)}
          note={imp ? clockNote(placeCut(imp, sourceBase), sourceBase) : null}
          older={!!cutId}
        />
        <p className="text-xs text-text-tertiary">
          {imp && `${visibleShots.length} shot${visibleShots.length === 1 ? '' : 's'} · ${defaultHandles}-frame handles`}
        </p>
        {imp && !cutId && <PreviewPrep assetId={assetId} canEdit={canEdit} offsetKnown={imp.frame_offset !== null && imp.frame_offset !== undefined} />}
        {imp && !cutId && (
          <PreviewProgress assetId={assetId} />
        )}
        </div>
        {error && <p className="mt-3 text-sm text-status-error print:hidden">{error}</p>}
        {cutId && list?.cut && <OlderCutBanner cut={list.cut} currentHref={`/projects/${projectId}/assets/${assetId}/vfx`} canEdit={role === 'owner' || role === 'editor'} />}
        {!cutId && <NewerVideoBanner imp={list?.import} />}
        {!imp && isLoading && <WorkspaceLoading layout="table" />}
        {!imp && !isLoading && (
          <div className="mt-10 rounded-xl border border-dashed border-border p-10 text-center text-sm text-text-tertiary">
            No VFX list yet. Import the AAF for this cut: each SubCap on your VFX label track becomes a shot, named by its
            text.
          </div>
        )}

        <TrackerPicture player={monitor} assetId={mediaAsset} versionId={imp ? mediaVersion : undefined}
          paused={preview !== null || reviewing !== null} fps={sourceBase?.fps || fps}
          entryKind="shot"
          reels={imp?.reels?.map(r=>({at:frameToSeconds(r.frame + playOffset, imp!, sourceBase), reel:r.reel}))}
                  reelTc={imp?.reels?.length ? t => reelTimecode(recordFrameAt(t, imp, sourceBase, playOffset), imp) : undefined}
          tc={(t) => imp ? timecode(recordFrameAt(t, imp, sourceBase, playOffset), fps) : ''}
          onTime={(seconds) => {
            // Keep the selected shot and its zoom when Space starts playback.
            // Hand back to live following once playback leaves that shot.
            if (selection || !imp || selectedIndex < 0 || monitor.current?.video()?.paused !== false) return
            const frame = recordFrameAt(seconds, imp, sourceBase, playOffset)
            const row = shots[selectedIndex]
            if (frame < row.record_in || frame >= row.record_out) setPicked(null)
          }}
          picked={picked ?? shots[liveIndex ?? -1]?.key ?? null}
          shotMode={inline && selection && imp ? {
            startup: startup.mini,
            assetId: mediaAsset, versionId: mediaVersion,
            shot: {
              key: inline.key + ':' + selection.serial,
              title: inline.shot_id,
              subtitle: [inline.description, timecode(inline.record_in, fps), (inline.record_out - inline.record_in) + 'f'].filter(Boolean).join(' · '),
              start: shotSeconds(inline.record_in, imp, sourceBase),
              end: frameToSeconds(inline.record_out, imp, sourceBase),
              frames: inline.record_out - inline.record_in,
            },
            fps,
            handles: shotFrames(inline, defaultHandles).handles,
            recordIn: inline.record_in,
            offset: playOffset,
            onOffset: canEdit ? (n) => void saveOffset(n) : undefined,
            onPrev: inlineIndex > 0 ? () => selectShot(shots[inlineIndex - 1], true) : undefined,
            onNext: inlineIndex + 1 < shots.length ? () => selectShot(shots[inlineIndex + 1], true) : undefined,
            onClose: leaveShot,
          } : undefined}
          onEdge={goEdge}
          focusRow={picked}
          zoomKey="shot"
          action={
            <button type="button" aria-label="Quick Look" disabled={quickIndex < 0}
              title={quickIndex < 0 ? 'Select a shot to open Quick Look' : 'Open this shot in a larger player (or double-click its row)'}
              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium text-text-primary hover:bg-bg-hover disabled:opacity-50"
              onClick={e => openPreview(quickIndex, e.currentTarget)}>
              <Expand size={14} /> <span>Quick Look</span>
            </button>
          }
          ranges={imp ? shots.map(r => ({
            id: r.key, label: r.shot_id,
            detail: [r.status, r.vendor, (r.handles ?? defaultHandles) + 'f handles'].filter(Boolean).join(' · '),
            t_in: frameToSeconds(r.record_in + playOffset, imp, sourceBase),
            t_out: frameToSeconds(r.record_out + playOffset, imp, sourceBase),
          })) : []}
          onPick={(id) => {
            const index = shots.findIndex(r => r.key === id)
            if (index < 0) return
            selectShot(shots[index], true)
          }} />
        <div className="ff-work-filters">
        {imp && (
          <TrackerFilters projectId={projectId} compare={list?.compare} canEdit={role === 'owner' || role === 'editor'}
            reels={reels} reel={reel} onReel={setReel}
            changes={changes} fps={fps} noun={['shot', 'shots']} filter={changeFilter} onFilter={setChangeFilter} listHref={`/projects/${projectId}/assets/${assetId}/changes`}
            active={showHidden || status !== 'all'} reset={() => { setStatus('all'); setShowHidden(false) }}>
            <select aria-label="Filter by shot status" data-filtered={showHidden || status !== 'all' ? '' : undefined}
              value={showHidden ? 'hidden' : status} onChange={e => {
                setShowHidden(e.target.value === 'hidden')
                setStatus(e.target.value === 'hidden' ? 'all' : e.target.value)
              }}>
              <option value="all">All statuses ({visibleShots.length})</option>
              {counts.filter(c => c.n || c.value === status).map(c =>
                <option key={c.value} value={c.value}>{c.label} ({c.n})</option>)}
              {(hiddenCount > 0 || showHidden) && <option value="hidden">Hidden ({hiddenCount})</option>}
            </select>
            <div className="ff-status-counts">
              {counts.filter(c => c.n > 0).sort((a,b) => b.n - a.n).slice(0, 4).map(c => (
                <button key={c.value} type="button" className={c.className}
                  aria-pressed={!showHidden && status === c.value}
                  onClick={() => { setShowHidden(false); setStatus(status === c.value ? 'all' : c.value) }}>
                  {c.label} {c.n}
                </button>
              ))}
            </div>
          </TrackerFilters>
        )}
        <datalist id="ff-vfx-vendor">
          {vendors.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>

        </div>
        {imp && (
          <div ref={playListRef} className="ff-dock-room ff-work-scroll mt-2 flex-1 overflow-auto overscroll-contain rounded-lg border border-border print:overflow-visible">
            <table className="min-w-full table-fixed border-collapse text-sm" style={{ width: tableWidth }}>
              <colgroup>
                <col style={{ width: PLAY_W }} />
                {shown.map((k) => (
                  <col key={k} style={{ width: cols.widths[k] ?? CUSTOM_WIDTH }} />
                ))}
              </colgroup>
              <thead className="sticky top-0 z-10 print:static">
                <tr className="bg-bg-secondary text-left text-[11px] uppercase tracking-wider text-text-tertiary">
                  <th className="print:hidden" />
                  {shown.map((k) => (
                    <ResizableTh
                      key={k}
                      width={cols.widths[k] ?? CUSTOM_WIDTH}
                      onResize={(px, done) => cols.setWidth(k, px, done)}
                      onReset={() => cols.reset(k)}
                      reorder={{ id: k, onMove: (from, to, side) => cols.move(allCols, from, to, side) }}
                    >
                      {k === 'still' ? '' : label(k)}
                    </ResizableTh>
                  ))}
                </tr>
              </thead>
              <tbody>
                <TrackerRows rows={shots} list={playListRef} selector="tr[data-shot-row]" estimate={72}
                  pinned={(s, i) => s.key === picked || i === preview || playLiveKeys.has(s.key) || playSelector === `[data-shot-row="${i}"]`}
                  anchor={(s, i, height) => (
                    <tr key={s.key} data-shot-row={i} data-collab-row={s.key} aria-hidden="true"
                      style={{ height: rowH.get(s.key) ?? height }}><td className="p-0" /></tr>
                  )}>
                  {(s, i) => (
                  <ContextMenuArea key={s.key} items={rowMenu(s, i)}>
                  <tr
                    // Right-click in a field keeps the browser's own menu (copy, paste).
                    onContextMenuCapture={keepFieldMenu}
                    style={rowH.get(s.key) ? { height: rowH.get(s.key)! } : undefined}
                    data-shot-row={i}
                    data-current={picked === s.key || playLiveKeys.has(s.key) ? '' : undefined}
                    data-collab-row={s.key}
                    onClick={(e) => {
                      const t = e.target as HTMLElement
                      if (t.closest('button, a, input, textarea, select, [contenteditable], [role="combobox"], [role="separator"]')) return
                      ;(document.activeElement as HTMLElement | null)?.blur?.()
                      if (e.detail <= 1) playToSoon(s, e.timeStamp)
                      else keepPlayhead()
                    }}
                    onDoubleClick={(e) => {
                      const t = e.target as HTMLElement
                      keepPlayhead()
                      // A double-click on the row's edge resets its height (fork).
                      if (onRowEdge()) return
                      if (!t.closest('input, textarea, select, button, a, [contenteditable], [role="combobox"]')) openPreview(i)
                    }}
                    className={cn(
                      'border-t border-border align-top outline-none hover:bg-white/[0.04]',
                      s.hidden && 'opacity-60',
                    )}
                  >
                    <td className="relative whitespace-nowrap px-1 py-2 print:hidden">
                      <RowGrip width={tableWidth} onChange={(px, done) => rowH.set(s.key, px, done)} />
                      <button
                        type="button"
                        onClick={(e) => {
                          setPicked(s.key)
                          openPreview(i, e.currentTarget)
                        }}
                        title="Preview this shot in Quick Look"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
                      >
                        <Play className="h-3.5 w-3.5" />
                      </button>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => (s.hidden_everywhere ? save(s, { hidden: false }) : hideHere(s, !s.hidden))}
                          title={s.hidden ? 'Show it again' : 'Hide this one (other places this shot is cut in stay)'}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
                        >
                          {s.hidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                        </button>
                      )}
                    </td>
                    <RowHeight.Provider value={rowH.get(s.key)}>
                      {shown.map((k) => React.cloneElement(cell(s, k), { 'data-collab-col': k } as React.HTMLAttributes<HTMLElement>))}
                    </RowHeight.Provider>
                  </tr>
                  </ContextMenuArea>
                  )}
                </TrackerRows>
              </tbody>
            </table>
            <BackToPlayhead finder={{
              data: shots, rate: fps, count: shots.length,
              fields: i => { const r = shots[i]; return [r.shot_id,timecode(r.record_in,fps),timecode(r.record_out,fps),r.description,r.status,r.vendor,r.notes,r.reel,Object.values(r.extra??{})] },
              target: i => `[data-shot-row="${i}"]`,
            }} listRef={playListRef} selector={playSelector} />
          </div>
        )}
      </div>
      {previewShot && imp && (
        <ShotPreview
          startup={startup.quick}
          assetId={mediaAsset}
          versionId={mediaVersion}
          shot={{
            key: previewShot.key,
            title: previewShot.shot_id,
            subtitle: [previewShot.description, `${timecode(previewShot.record_in, fps)} · ${previewShot.record_out - previewShot.record_in}f`]
              .filter(Boolean)
              .join(' · '),
            start: shotSeconds(previewShot.record_in, imp, sourceBase),
            end: frameToSeconds(previewShot.record_out, imp, sourceBase),
            frames: previewShot.record_out - previewShot.record_in,
          }}
          fps={fps}
          origin={previewOrigin}
          offset={imp.frame_offset ?? 0}
          handles={shotFrames(previewShot, defaultHandles).handles}
          recordIn={previewShot.record_in}
          onOffset={canEdit ? (n) => void saveOffset(n) : undefined}
          onPrev={preview! > 0 ? () => showQuick(preview! - 1) : undefined}
          onNext={preview! < shots.length - 1 ? () => showQuick(preview! + 1) : undefined}
          onClose={() => {
            if (preview !== null && shots[preview]) setPicked(shots[preview].key)
            setPreview(null)
          }}
        />
      )}
    </div>
  )
}

/** A shot's handles: empty means the project's default. */
function HandlesInput({ value, fallback, onSave }: { value: number | null; fallback: number; onSave: (v: number | null) => void }) {
  const [draft, setDraft] = React.useState(value === null ? '' : String(value))
  const [seen, setSeen] = React.useState(value)
  if (value !== seen) {
    setSeen(value)
    setDraft(value === null ? '' : String(value))
  }
  const commit = () => {
    const t = draft.trim()
    const next = t === '' ? null : Math.max(0, Math.min(500, Math.round(Number(t))))
    if (t !== '' && !Number.isFinite(Number(t))) {
      setDraft(value === null ? '' : String(value))
      return
    }
    if (next !== value) onSave(next)
  }
  return (
    <input
      value={draft}
      placeholder={String(fallback)}
      inputMode="numeric"
      title="Handle frames each side for this shot (empty: the project's default)"
      onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ''))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
      }}
      className={cn(
        'w-8 rounded border border-transparent bg-transparent px-0.5 text-center outline-none placeholder:text-text-tertiary hover:border-border focus:border-accent',
        value !== null && 'text-amber-300',
      )}
    />
  )
}

/** Which columns show, the project's own columns, and the default handles. */
function ColumnsMenu({
  builtIn,
  custom,
  hidden,
  canEdit,
  handles,
  onToggle,
  onColumns,
  onHandles,
}: {
  builtIn: { key: string; label: string }[]
  custom: VfxCustomColumn[]
  hidden: string[]
  canEdit: boolean
  handles: number
  onToggle: (key: string) => void
  onColumns: (columns: VfxCustomColumn[]) => void
  onHandles: (handles: number) => void
}) {
  const [name, setName] = React.useState('')
  const [h, setH] = React.useState(String(handles))
  const [seenH, setSeenH] = React.useState(handles)
  if (handles !== seenH) {
    setSeenH(handles)
    setH(String(handles))
  }
  const add = () => {
    const label = name.trim()
    if (!label) return
    let key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'col'
    while (custom.some((c) => c.key === key)) key = `${key}_2`
    onColumns([...custom, { key, label }])
    setName('')
  }
  const row = (key: string, lbl: string, extra?: React.ReactNode) => (
    <div key={key} className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-white/5">
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs text-text-primary">
        <input type="checkbox" className="accent-[var(--accent)]" checked={!hidden.includes(key)} onChange={() => onToggle(key)} />
        <span className="truncate">{lbl}</span>
      </label>
      {extra}
    </div>
  )
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button variant="secondary" size="sm">
          <Columns3 className="mr-1.5 h-3.5 w-3.5" /> Columns
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 max-h-[70vh] w-72 overflow-y-auto rounded-xl border border-white/10 bg-[#1a1a1f] p-2 shadow-2xl"
        >
          <p className="px-1.5 pb-1 text-[11px] uppercase tracking-wider text-text-tertiary">Show</p>
          {builtIn.map((c) => row(c.key, c.label))}
          {(custom.length > 0 || canEdit) && (
            <p className="mt-2 px-1.5 pb-1 text-[11px] uppercase tracking-wider text-text-tertiary">This project&apos;s columns</p>
          )}
          {custom.map((c) =>
            row(
              `x_${c.key}`,
              c.label,
              canEdit ? (
                <button
                  type="button"
                  title="Remove this column (its values are kept, and come back if you add it again)"
                  onClick={() => onColumns(custom.filter((x) => x.key !== c.key))}
                  className="rounded p-1 text-text-tertiary hover:bg-white/10 hover:text-status-error"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              ) : null,
            ),
          )}
          {canEdit && (
            <form
              className="mt-1 flex items-center gap-1.5 px-1.5"
              onSubmit={(e) => {
                e.preventDefault()
                add()
              }}
            >
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="New column, e.g. Bid"
                maxLength={60}
                className="h-7 min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary outline-none focus:border-accent"
              />
              <button type="submit" className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-white/10" title="Add column">
                <Plus className="h-3.5 w-3.5" />
              </button>
            </form>
          )}
          {canEdit && (
            <div className="mt-3 flex items-center gap-2 border-t border-white/10 px-1.5 pt-2 text-xs text-text-secondary">
              <span className="flex-1">Handles each side (frames)</span>
              <input
                value={h}
                inputMode="numeric"
                onChange={(e) => setH(e.target.value.replace(/[^0-9]/g, ''))}
                onBlur={() => {
                  const n = Math.max(0, Math.min(500, Number(h) || 0))
                  if (n !== handles) onHandles(n)
                  else setH(String(handles))
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                }}
                className="h-7 w-14 rounded-md border border-border bg-bg-tertiary px-2 text-center text-xs text-text-primary outline-none focus:border-accent"
              />
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Inline text that saves on blur or Enter. */
function Field({
  value,
  list,
  disabled,
  onSave,
}: {
  value: string
  list?: string
  disabled?: boolean
  onSave: (v: string) => void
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
  if (tall) {
    return (
      <textarea
        value={draft}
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
        style={{ height: Math.max(28, tall - 10) }}
        className="block w-full resize-none rounded-md border border-transparent bg-transparent px-2 py-1 text-sm leading-snug text-text-primary outline-none hover:border-border focus:border-accent focus:bg-bg-secondary"
      />
    )
  }
  return (
    <input
      value={draft}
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
      className="w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-sm text-text-primary outline-none hover:border-border focus:border-accent focus:bg-bg-secondary"
    />
  )
}


function OpeningTimes({ mini, quick }: { mini?: ShotStartup; quick?: ShotStartup }) {
  if (!mini && !quick) return null
  return <div className="mt-2 space-y-1 border-t border-border pt-2 tabular-nums">
    <strong>Last shot load</strong>
    {mini && <p>Mini-player · {mini.summary()}</p>}
    {quick && <p>Quick Look · {quick.summary()}</p>}
  </div>
}
