'use client'

/**
 * The picture change list (fork): what's seen in this cut against an earlier
 * one, event by event, with the VFX shots and music cues each change touches.
 * Stacked tracks are flattened to the topmost clip, as the picture plays.
 */
import { CutReview } from '@/components/editorial/cut-review'
import { nearestSpan, useEntryCenter } from '@/hooks/use-entry-center'
import { InfoTip } from '@/components/ui/info-tip'
import { ShareAsLink } from '@/components/editorial/share-as-link'
import * as React from 'react'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import { AvidMarkersButton } from '@/components/editorial/avid-markers-button'
import useSWR from 'swr'
import { AlertTriangle, ArrowRight, Download, Share2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { downloadAuthed } from '@/lib/tracker-export'
import { cutLabel, type CutInfo } from '@/lib/edit-history'
import { RowFinder } from '@/components/editorial/row-finder'
import { DIFF_KIND, diffCsv, eventName, type CutDiff, type DiffChange, type DiffKind } from '@/lib/cut-diff'
import { MenuAction, ToolbarMenu } from '@/components/editorial/tracker-toolbar'
import { ResizableTh, useTableColumns, useColumnOrder } from '@/lib/table-columns'
import { ChangeMap, type BarMarker, type MapWindows } from '@/components/editorial/change-map'
import { CHANGE_COLS, Chip, ChangeRow } from '@/components/editorial/change-rows'
import { makeHeads } from '@/lib/play-heads'
import { useChangesLayout } from '@/components/editorial/changes-layout'
import { playheadKey, rememberedSeconds } from '@/lib/playhead'
import { newToOldExact } from '@/lib/gang'
import { linksOf } from '@/lib/twin-links'
import { NO_MAP, TwinPlayer, type TwinHandle, type TwinSide } from '@/components/editorial/twin-player'

const widths: Record<string,number> = { change:110, new:120, clip:238, was:244, trim:116, shift:70, vfx:104, music:96 }
const labels: Record<string,string> = { change:'Change', new:'New cut', clip:'Clip', was:'Was', trim:'Trim', shift:'Shift', vfx:'VFX', music:'Music' }
type Filter = DiffKind | 'vfx' | 'music' | 'overlay' | 'picture' | null

export default function ChangesPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const [against, setAgainst] = React.useState<string>('')
  const [to, setTo] = React.useState<string>('')
  const [filter, setFilter] = React.useState<Filter>(null)
  const q = new URLSearchParams()
  if (against) q.set('against', against)
  if (to) q.set('to', to)
  const key = `/assets/${assetId}/cut-diff${q.toString() ? `?${q}` : ''}`
  const { data, error, isLoading } = useSWR<CutDiff>(key, (k: string) => api.get<CutDiff>(k), { revalidateOnFocus: false })
  const { data: cuts } = useSWR<CutInfo[]>(`/projects/${projectId}/edit-history`, (k: string) => api.get<CutInfo[]>(k))

  // Columns in the order they were dragged into (fork).
  const colOrder = useColumnOrder('ff:changes-columns')
  const cols = colOrder.ordered(CHANGE_COLS)
  const columns = useTableColumns('ff:changes-widths', widths)
  const changes = React.useMemo(() => Array.isArray(data?.changes) ? data.changes : [], [data])
  const positions = React.useMemo(() => new Map(changes.map((c, i) => [c, i + 1] as const)), [changes])
  const numberOf = (c: (typeof changes)[number]) => positions.get(c) ?? 0
  // Both cuts side by side (fork): a change shows in each, playing together.
  const barMarker = React.useRef<BarMarker>(null)
  const twin = React.useRef<TwinHandle>(null)
  // Bumped to zoom the map in on a change picked from the list (fork).
  const [zoomTick, setZoomTick] = React.useState(0)
  // Gang (fork): the change map's switch, which the players' own bars follow too.
  const [windows, setWindows] = React.useState<MapWindows | null>(null)
  const [gang, setGang] = React.useState(true)
  const links = React.useMemo(() => linksOf(data), [data])
  const [playingAt, setPlayingAt] = React.useState<number | null>(null)
  // A shot picked that isn't a change (fork): double-clicked on the map, or
  // gone to with I or O. Its stretch in each cut, record frames.
  const [shotPicked, setShotPicked] = React.useState<{ old: [number, number] | null; new: [number, number] | null } | null>(null)
  // Where each player is, for the change map (fork): outside React state.
  const [heads] = React.useState(makeHeads)
  const side = (c: CutDiff['from']): TwinSide => ({
    assetId: c.asset_id, versionId: c.version_id, label: cutLabel(c).title,
    fps: c.fps || 24, startFrame: c.start_frame || 0, frameOffset: c.frame_offset ?? 0,
  })
  // The universal playhead (fork): the newer cut opens where you were in
  // it; the older one where the change map pairs that frame, else at its
  // own last place.
  const oldStart = (d: CutDiff): number | null => {
    if (!d.from || !d.to) return null
    const to = side(d.to)
    const from = side(d.from)
    const t = rememberedSeconds(playheadKey(to.assetId, to.versionId))
    if (t !== null) {
      const rec = to.startFrame - to.frameOffset + Math.floor(t * to.fps + 1e-6)
      const old = newToOldExact(d.sync ?? undefined, rec)
      if (old !== null) return Math.max(0, (old - from.startFrame + from.frameOffset + 0.5) / from.fps)
    }
    return rememberedSeconds(playheadKey(from.assetId, from.versionId))
  }
  const show = (c: DiffChange, n: number, start = true, at?: { old: number | null; new: number | null }) => {
    setPlayingAt(n)
    setShotPicked(null)
    if (!at) setZoomTick((t) => t + 1)
    const newRec = c.new?.rec_in ?? c.at
    const oldRec = c.old?.rec_in ?? c.at - (c.shift || 0)
    // What changed, in each cut (fork): the event's own stretch where it is
    // in that cut, else the place it was added or taken out.
    twin.current?.go(at?.old ?? oldRec, at?.new ?? newRec, start, {
      old: c.old ? { in: c.old.rec_in, out: c.old.rec_out } : { in: oldRec, out: oldRec },
      new: c.new ? { in: c.new.rec_in, out: c.new.rec_out } : { in: newRec, out: newRec },
    }, !!at)
    requestAnimationFrame(() => document.querySelector(`[data-change-row="${n}"]`)?.scrollIntoView({ block: 'nearest' }))
  }
  const { page: layoutPage, panel: layoutPanel, list: layoutList, divider: layoutDivider } = useChangesLayout(!!(data?.from && data.to && !data.missing.length && changes.length))
  const shown = React.useMemo(() => changes.filter((c) =>
    !filter ? true : filter === 'vfx' ? c.vfx.length > 0 : filter === 'music' ? c.music.length > 0 : filter === 'overlay' ? !!c.overlay : filter === 'picture' ? !c.overlay : c.kind === filter,
  ), [changes, filter])
  const marks = React.useMemo(() => ({
    old: shown.map(c => c.old?.rec_in ?? c.at - (c.shift || 0)),
    new: shown.map(c => c.new?.rec_in ?? c.at),
  }), [shown])
  // Changes are displayed in the later cut's record clock. A deletion
  // has a location there even when it has no duration on that side.
  const entryKey = data?.to ? playheadKey(data.to.asset_id, data.to.version_id) : null
  useEntryCenter(layoutList, entryKey && key, list => {
    if (!data?.to || playingAt !== null) return null
    const t = rememberedSeconds(entryKey)
    const to = side(data.to)
    const at = t === null ? heads.get().new : to.startFrame - to.frameOffset + Math.floor(t * to.fps + 1e-6)
    const i = nearestSpan(shown, at, c => [c.new?.rec_in ?? c.at, c.new?.rec_out ?? c.at])
    return i < 0 ? null : list.querySelector('[data-change-row="' + numberOf(shown[i]) + '"]')
  })
  // ↑/↓ from change to change, as in the sync checker (fork); it lands paused
  // on the change, ready to step or play.
  const moveRef = React.useRef<(by: number) => void>(() => {})
  React.useEffect(() => {
    moveRef.current = (by: number) => {
      if (!shown.length) return
      const i = shown.findIndex((c) => numberOf(c) === playingAt)
      const j = i < 0 ? (by > 0 ? 0 : shown.length - 1) : Math.max(0, Math.min(shown.length - 1, i + by))
      show(shown[j], numberOf(shown[j]), false)
    }
  })
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        moveRef.current(e.key === 'ArrowDown' ? 1 : -1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const vfxTouched = new Set(changes.flatMap((c) => c.vfx))
  const musicTouched = new Set(changes.flatMap((c) => c.music))

  const download = () => {
    if (!data) return
    const blob = new Blob([diffCsv(data)], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `Change list ${cutLabel(data.from).title} to ${cutLabel(data.to).title}.csv`.replace(/[^\w .-]+/g, ' ')
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const cutOptions = (cuts ?? []).map((c) => (
    <option key={c.id} value={c.id}>
      {cutLabel(c).title} · {cutLabel(c).detail}
    </option>
  ))

  return (
    <div ref={layoutPage} className="ff-changes absolute inset-0 overflow-y-auto bg-bg-primary">
      <div className="mx-auto w-full px-3 py-2 sm:px-4 md:flex md:h-full md:flex-col md:[&>*]:shrink-0">
        <div className="ff-tool-head flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-sm font-semibold text-text-primary">Picture Changes</h1>
          <span className="flex-1" />

          <div className="ff-tool-actions">
            {data?.from && data.to && !data.missing.length && changes.length > 0 && (
              <CutReview key={key} project={projectId} selected={playingAt}
                diff={{...data,to:{...data.to,current:cuts?.some(c=>c.id===data.to.id && c.current)}}}
                inspect={i=>{setFilter(null);show(changes[i],i+1,false)}} />
            )}
            <InfoTip label="About this tool">What&apos;s seen in each cut, event by event: on stacked video tracks only the top clip counts, the way it plays, and a clip covered by a cutaway still counts as one shot. VFX IDs and other SubCaps aren&apos;t picture, and titles, keyed graphics and PIPs are listed as overlays, so they don&apos;t hide the shot under them. Click a change to see it in both cuts; Loop, Old then new, and Mark work on it or a stretch you mark on the map. Space plays, J/K/L shuttle, ← → step, ↑ ↓ change rows, 6 plays old then new and T shows clip info.</InfoTip>
            <ToolbarMenu label="Share & export" icon={<Share2 className="h-3.5 w-3.5" />}>
              <ShareAsLink projectId={projectId} assetId={assetId} cutName={data?.to ? cutLabel(data.to as unknown as CutInfo).title : null} tab="include_changes" />
              {data && changes.length > 0 && <MenuAction icon={<Download className="h-4 w-4" />} onClick={download}>CSV change list</MenuAction>}
              {data && changes.length > 0 && (
                <MenuAction
                  icon={<Download className="h-4 w-4" />}
                  hint="A change list per reel, with the running shift, and old and new EDLs for conform tools"
                  onClick={() => {
                    const q = new URLSearchParams()
                    if (against) q.set('against', against)
                    if (to) q.set('to', to)
                    void downloadAuthed(`/assets/${assetId}/cut-diff/sound${q.toString() ? `?${q}` : ''}`, 'sound change lists.zip')
                  }}
                >
                  Change lists for sound
                </MenuAction>
              )}
              <AvidMarkersButton assetId={assetId} />
            </ToolbarMenu>
          </div>
          <div className="ff-cut-comparison">
            <label>
              <span aria-hidden="true">Earlier</span>
              <select
                aria-label="Earlier cut"
                title={data?.from ? 'Earlier cut · ' + cutLabel(data.from).title + ' · ' + cutLabel(data.from).detail : 'Earlier cut'}
                value={against || data?.from?.id || ''}
                onChange={(e) => {setPlayingAt(null);setAgainst(e.target.value)}}
                className="min-w-0 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary"
              >
                {!cuts && data?.from && <option value={data.from.id}>{cutLabel(data.from).title}</option>}
                {cutOptions}
              </select>
            </label>
            <ArrowRight className="h-4 w-4 text-text-tertiary" />
            <label>
              <span aria-hidden="true">Later</span>
              <select
                aria-label="Later cut"
                title={data?.to ? 'Later cut · ' + cutLabel(data.to).title + ' · ' + cutLabel(data.to).detail : 'Later cut'}
                value={to || data?.to?.id || ''}
                onChange={(e) => {setPlayingAt(null);setTo(e.target.value)}}
                className="min-w-0 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary"
              >
                {!cuts && data?.to && <option value={data.to.id}>{cutLabel(data.to).title}</option>}
                {cutOptions}
              </select>
            </label>
          </div>
        </div>

        {isLoading && <p className="mt-6 text-sm text-text-tertiary">Comparing…</p>}
        {error && <p className="mt-6 text-sm text-status-error">{error instanceof ApiError ? error.detail : "Couldn't compare the cuts"}</p>}
        {data && data.missing.length > 0 && (
          <div className="mt-6 flex max-w-2xl gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {data.missing.map((w) => cutLabel(w === 'from' ? data.from : data.to).title).join(' and ')}{' '}
              {data.missing.length === 1 ? 'has' : 'have'} no picture tracks on record: import that cut&apos;s AAF again (with its
              video tracks) to compare it.
            </span>
          </div>
        )}

        {data && data.missing.length === 0 && (
          <>
            <div className="ff-change-filters my-1 flex flex-wrap items-center gap-1.5">
              <Chip on={filter === null} onClick={() => setFilter(null)}>
                All {changes.length}
              </Chip>
              {(Object.keys(DIFF_KIND) as DiffKind[])
                .filter((k) => data.counts[k])
                .map((k) => (
                  <Chip key={k} on={filter === k} className={DIFF_KIND[k].className} onClick={() => setFilter(filter === k ? null : k)}>
                    {data.counts[k]} {DIFF_KIND[k].label.toLowerCase()}
                  </Chip>
                ))}
              {(data.counts.overlay ?? 0) > 0 && (
                <>
                  <Chip on={filter === 'picture'} onClick={() => setFilter(filter === 'picture' ? null : 'picture')}>
                    Picture only
                  </Chip>
                  <Chip on={filter === 'overlay'} onClick={() => setFilter(filter === 'overlay' ? null : 'overlay')}>
                    {data.counts.overlay} overlay{data.counts.overlay === 1 ? '' : 's'}
                  </Chip>
                </>
              )}
              {vfxTouched.size > 0 && (
                <Chip on={filter === 'vfx'} onClick={() => setFilter(filter === 'vfx' ? null : 'vfx')}>
                  {vfxTouched.size} VFX shot{vfxTouched.size === 1 ? '' : 's'} touched
                </Chip>
              )}
              {musicTouched.size > 0 && (
                <Chip on={filter === 'music'} onClick={() => setFilter(filter === 'music' ? null : 'music')}>
                  {musicTouched.size} music cue{musicTouched.size === 1 ? '' : 's'} touched
                </Chip>
              )}
              <RowFinder list={layoutList} source={{
                data: shown, count: shown.length,
                fields:i=>{const c=shown[i];return [DIFF_KIND[c.kind].label,eventName(c.old),eventName(c.new),c.old?.tape,c.new?.tape,c.vfx,c.music]},
                target:i=>`[data-change-row="${numberOf(shown[i])}"]`,
              }}/>
              <span className="text-xs text-text-tertiary">· {data.counts.unchanged ?? 0} events the same</span>
            <div className="ff-context ml-auto flex items-center gap-3 truncate px-2 text-xs text-text-secondary">
                {playingAt && changes[playingAt - 1] && <>
              <span>#{playingAt} · {DIFF_KIND[changes[playingAt - 1].kind].label}</span>
              <span className="font-mono">Δ {changes[playingAt - 1].length}f</span>
              <span>Running shift {changes[playingAt - 1].shift ?? 0}f</span>
            </>}
              </div>
            </div>

            {data.from && data.to && (
              <div ref={layoutPanel} className="ff-pair bg-bg-primary" data-has-map={data.map ? "" : undefined}>
                <div className="ff-change-monitors">
                <TwinPlayer
                  key={`${data.from.id}-${data.to.id}`}
                  ref={twin}
                  barMarker={data.map ? barMarker : undefined}
                  from={{ ...side(data.from), shots: data.map?.old.shots, startAt: oldStart(data) }}
                  to={{ ...side(data.to), shots: data.map?.new.shots, remember: true }}
                  marks={marks}
                  onRecs={heads.set}
                  gang={gang ? data.sync ?? NO_MAP : null}
                  links={links}
                  windows={gang && data.map ? windows : null}
                  onShot={(r) => {
                    // I or O went to a clip: the picked change is let go.
                    setPlayingAt(null)
                    setShotPicked({ old: r.old && [r.old.in, r.old.out], new: r.new && [r.new.in, r.new.out] })
                  }}
                />
                </div>
                <ChangeMap
                  key={`${data.from.id}-${data.to.id}`}
                  barMarker={barMarker}
                  data={data}
                  shown={shown}
                  picked={playingAt ? changes[playingAt - 1] ?? null : null}
                  onPickAt={(c, at) => show(c, numberOf(c), twin.current?.isPlaying() ?? false, at)}
                  onScrubEnd={() => twin.current?.scrubEnd()}
                  onPick={(c) => {
                    const n = numberOf(c)
                    show(c, n)
                    document.querySelector(`[data-change-row="${n}"]`)?.scrollIntoView({ block: 'nearest' })
                  }}
                  heads={heads}
                  onWindows={setWindows}
                  onScrub={(o, n, by) => twin.current?.scrub(o, n, by)}
                  zoomTick={zoomTick}
                  gang={gang}
                  onGang={setGang}
                  onMark={(o, n) => {
                    setShotPicked(null)
                    twin.current?.mark({ old: o && { in: o[0], out: o[1] }, new: n && { in: n[0], out: n[1] } })
                  }}
                  shotPicked={shotPicked}
                  onPickShot={(at) => {
                    // A shot that isn't a change, double-clicked (fork): picked
                    // like one, played from its head, I and O to its ends.
                    const m = data.map
                    if (!m) return
                    const of = (cuts: number[], span: number[], f: number | null): [number, number] | null => {
                      if (f === null) return null
                      let lo = span[0]
                      let hi = span[1]
                      for (const c of cuts) {
                        if (c <= f) lo = c
                        else {
                          hi = c
                          break
                        }
                      }
                      return [lo, Math.max(lo + 1, hi)]
                    }
                    const r = { old: of(m.old.cuts, m.old.span, at.old), new: of(m.new.cuts, m.new.span, at.new) }
                    setPlayingAt(null)
                    setShotPicked(r)
                    twin.current?.go(r.old?.[0] ?? null, r.new?.[0] ?? null, true, {
                      old: r.old && { in: r.old[0], out: r.old[1] },
                      new: r.new && { in: r.new[0], out: r.new[1] },
                    }, true)
                  }}
                  onUnmark={() => {
                    // Back to the picked change's stretch, if there is one.
                    const c = playingAt !== null ? changes[playingAt - 1] ?? null : null
                    if (!c) {
                      twin.current?.setRange({ old: null, new: null })
                      return
                    }
                    const newRec = c.new?.rec_in ?? c.at
                    const oldRec = c.old?.rec_in ?? c.at - (c.shift || 0)
                    twin.current?.setRange({
                      old: c.old ? { in: c.old.rec_in, out: c.old.rec_out } : { in: oldRec, out: oldRec },
                      new: c.new ? { in: c.new.rec_in, out: c.new.rec_out } : { in: newRec, out: newRec },
                    })
                  }}
                />
                {changes.length > 0 && layoutDivider}
              </div>
            )}

            {changes.length === 0 ? (
              <p className="mt-6 text-sm text-text-tertiary">The picture is the same in both cuts.</p>
            ) : (
              <div ref={layoutList} className="ff-changes-list ff-dock-room min-h-[146px] flex-1 overflow-auto rounded-lg border border-border">
                <table className="w-full table-fixed text-sm" style={{minWidth:columns.total + 48}}>
                  <colgroup>
                    <col style={{width:48}} />
                    {cols.map(k => <col key={k} style={{width:columns.widths[k]}} />)}
                  </colgroup>
                  <thead className="bg-bg-secondary text-left text-[11px] uppercase tracking-wide text-text-tertiary">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      {cols.map(k => (
                        <ResizableTh key={k} width={columns.widths[k]}
                          onResize={(px, done) => columns.setWidth(k, px, done)}
                          onReset={() => columns.reset(k)}
                          reorder={{id:k, onMove:(from, to, side) => colOrder.move(CHANGE_COLS, from, to, side)}}>
                          {labels[k]}
                        </ResizableTh>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((c) => (
                      <ChangeRow
                        key={`${c.kind}${c.at}${eventName(c.new)}${eventName(c.old)}`}
                        n={numberOf(c)}
                        c={c}
                        d={data}
                        on={playingAt === numberOf(c)}
                        onShow={() => show(c, numberOf(c))}
                        cols={cols}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

