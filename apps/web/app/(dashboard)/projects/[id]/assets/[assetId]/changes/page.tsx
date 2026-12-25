'use client'

/**
 * The picture change list (fork): what's seen in this cut against an earlier
 * one, event by event, with the VFX shots and music cues each change touches.
 * Stacked tracks are flattened to the topmost clip, as the picture plays.
 */
import { InfoTip } from '@/components/ui/info-tip'
import { ShareAsLink } from '@/components/editorial/share-as-link'
import * as React from 'react'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import Link from 'next/link'
import { AvidMarkersButton } from '@/components/editorial/avid-markers-button'
import useSWR from 'swr'
import { useKeepReview } from '@/components/editorial/keep-review'
import { AlertTriangle, ArrowLeft, ArrowRight, Download, Share2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { downloadAuthed } from '@/lib/tracker-export'
import { Button } from '@/components/ui/button'
import { cutLabel, type CutInfo } from '@/lib/edit-history'
import { DIFF_KIND, diffCsv, eventName, type CutDiff, type DiffChange, type DiffKind } from '@/lib/cut-diff'
import { MenuAction, ToolbarMenu } from '@/components/editorial/tracker-toolbar'
import { reorderProps, useColumnOrder } from '@/lib/table-columns'
import { ChangeMap } from '@/components/editorial/change-map'
import { CHANGE_COLS, Chip, ChangeRow } from '@/components/editorial/change-rows'
import { makeHeads } from '@/lib/play-heads'
import { StageGrip, useStageHeight } from '@/lib/stage-height'
import { playheadKey, rememberedSeconds } from '@/lib/playhead'
import { newToOldExact } from '@/lib/gang'
import { linksOf } from '@/lib/twin-links'
import { NO_MAP, TwinPlayer, type TwinHandle, type TwinSide } from '@/components/editorial/twin-player'

type Filter = DiffKind | 'vfx' | 'music' | 'overlay' | 'picture' | null

export default function ChangesPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  const { keep, replace } = useKeepReview()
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
  const colDrag = (k: string) => reorderProps(k, (from, to, side) => colOrder.move(CHANGE_COLS, from, to, side))
  const changes = Array.isArray(data?.changes) ? data!.changes : []
  // Both cuts side by side (fork): a change shows in each, playing together.
  const twin = React.useRef<TwinHandle>(null)
  // Bumped to zoom the map in on a change picked from the list (fork).
  const [zoomTick, setZoomTick] = React.useState(0)
  // Gang (fork): the change map's switch, which the players' own bars follow too.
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
  // How tall the sticky players are, for the table's header to sit under.
  const pageRef = React.useRef<HTMLDivElement>(null)
  const playersRef = React.useRef<HTMLDivElement>(null)
  // The pictures' height, dragged by the handle under the change map (fork).
  const [stageH, setStageH] = useStageHeight('changes')
  React.useEffect(() => {
    const el = playersRef.current
    const page = pageRef.current
    if (!el || !page) return
    const set = () => page.style.setProperty('--ff-players-h', `${el.offsetHeight}px`)
    set()
    const ro = new ResizeObserver(set)
    ro.observe(el)
    return () => ro.disconnect()
  })
  const shown = changes.filter((c) =>
    !filter ? true : filter === 'vfx' ? c.vfx.length > 0 : filter === 'music' ? c.music.length > 0 : filter === 'overlay' ? !!c.overlay : filter === 'picture' ? !c.overlay : c.kind === filter,
  )
  // ↑/↓ from change to change, as in the sync checker (fork); it lands paused
  // on the change, ready to step or play.
  const moveRef = React.useRef<(by: number) => void>(() => {})
  React.useEffect(() => {
    moveRef.current = (by: number) => {
      if (!shown.length) return
      const i = shown.findIndex((c) => changes.indexOf(c) + 1 === playingAt)
      const j = i < 0 ? (by > 0 ? 0 : shown.length - 1) : Math.max(0, Math.min(shown.length - 1, i + by))
      show(shown[j], changes.indexOf(shown[j]) + 1, false)
    }
  })
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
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
    <div ref={pageRef} className="ff-dock-room absolute inset-0 overflow-y-auto bg-bg-primary">
      <div className="mx-auto w-full max-w-[1600px] px-3 py-3 sm:px-6 sm:py-5">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Link href={keep(`/projects/${projectId}/assets/${assetId}/vfx`)} replace={replace} className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
            <ArrowLeft className="h-4 w-4" /> VFX tracker
          </Link>
          <Link href={keep(`/projects/${projectId}/assets/${assetId}/cue-sheet`)} replace={replace} className="text-sm text-text-secondary hover:text-text-primary">
            Music cue sheet
          </Link>
          <div className="flex-1" />
          <InfoTip label="About this tool">What&apos;s seen in each cut, event by event: on stacked video tracks only the top clip counts, the way it plays, and a clip covered by a cutaway still counts as one shot. VFX IDs and other SubCaps aren&apos;t picture, and titles, keyed graphics and PIPs are listed as overlays, so they don&apos;t hide the shot under them. Click a change to see it in both cuts; Loop, Old then new, and Mark work on it or a stretch you mark on the map.</InfoTip>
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

        <h1 className="text-lg font-semibold text-text-primary">Picture changes</h1>

        <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          <select
            aria-label="Earlier cut"
            value={against || data?.from?.id || ''}
            onChange={(e) => setAgainst(e.target.value)}
            className="max-w-[22rem] rounded-md border border-border bg-bg-tertiary px-2 py-1.5 text-sm text-text-primary"
          >
            {!cuts && data?.from && <option value={data.from.id}>{cutLabel(data.from).title}</option>}
            {cutOptions}
          </select>
          <ArrowRight className="h-4 w-4 text-text-tertiary" />
          <select
            aria-label="Later cut"
            value={to || data?.to?.id || ''}
            onChange={(e) => setTo(e.target.value)}
            className="max-w-[22rem] rounded-md border border-border bg-bg-tertiary px-2 py-1.5 text-sm text-text-primary"
          >
            {!cuts && data?.to && <option value={data.to.id}>{cutLabel(data.to).title}</option>}
            {cutOptions}
          </select>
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
            <div className="mt-4 flex flex-wrap items-center gap-1.5">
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
              <span className="text-xs text-text-tertiary">· {data.counts.unchanged ?? 0} events the same</span>
            </div>

            {data.from && data.to && (
              <div ref={playersRef} className="sticky top-0 z-10 mt-3 bg-bg-primary pb-2 pt-1">
                <TwinPlayer
                  key={`${data.from.id}-${data.to.id}`}
                  ref={twin}
                  from={{ ...side(data.from), shots: data.map?.old.shots, startAt: oldStart(data) }}
                  to={{ ...side(data.to), shots: data.map?.new.shots, remember: true }}
                  marks={{
                    old: shown.map((c) => c.old?.rec_in ?? c.at - (c.shift || 0)),
                    new: shown.map((c) => c.new?.rec_in ?? c.at),
                  }}
                  onRecs={heads.set}
                  gang={gang ? data.sync ?? NO_MAP : null}
                  links={links}
                  stageHeight={stageH}
                  onShot={(r) => {
                    // I or O went to a clip: the picked change is let go.
                    setPlayingAt(null)
                    setShotPicked({ old: r.old && [r.old.in, r.old.out], new: r.new && [r.new.in, r.new.out] })
                  }}
                />
                <ChangeMap
                  data={data}
                  shown={shown}
                  picked={playingAt ? changes[playingAt - 1] ?? null : null}
                  onPickAt={(c, at) => show(c, changes.indexOf(c) + 1, twin.current?.isPlaying() ?? false, at)}
                  onScrubEnd={() => twin.current?.scrubEnd()}
                  onPick={(c) => {
                    const n = changes.indexOf(c) + 1
                    show(c, n)
                    document.querySelector(`[data-change-row="${n}"]`)?.scrollIntoView({ block: 'nearest' })
                  }}
                  heads={heads}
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
                <StageGrip target={() => playersRef.current?.querySelector('[data-stage]')} onChange={setStageH} className="mt-1" />
              </div>
            )}

            {changes.length === 0 ? (
              <p className="mt-6 text-sm text-text-tertiary">The picture is the same in both cuts.</p>
            ) : (
              // The header row stays under the players while the rows scroll
              // (fork). The page scrolls, not the table: on a wide window the
              // table doesn't scroll sideways, so its header can stick; on a
              // phone it scrolls sideways and the header scrolls away.
              <div className="mt-3 rounded-lg border border-border max-md:overflow-x-auto md:overflow-x-clip">
                <table className="w-full min-w-[900px] text-sm md:[&_th]:sticky md:[&_th]:top-[var(--ff-players-h,0px)] md:[&_th]:z-[9] [&_th]:bg-bg-secondary">
                  <thead className="bg-bg-secondary text-left text-[11px] uppercase tracking-wide text-text-tertiary">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      {cols.map((k) => ({
                        change: <th key="change" {...colDrag('change')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Change</th>,
                        new: <th key="new" {...colDrag('new')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">New cut</th>,
                        clip: <th key="clip" {...colDrag('clip')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Clip</th>,
                        was: <th key="was" {...colDrag('was')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Was</th>,
                        trim: <th key="trim" {...colDrag('trim')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Trim</th>,
                        shift: <th key="shift" {...colDrag('shift')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Shift</th>,
                        vfx: <th key="vfx" {...colDrag('vfx')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">VFX</th>,
                        music: <th key="music" {...colDrag('music')} className="cursor-grab data-[col-over=before]:shadow-[inset_2px_0_0_var(--accent)] data-[col-over=after]:shadow-[inset_-2px_0_0_var(--accent)] px-3 py-2">Music</th>,
                      } as Record<string, React.ReactNode>)[k])}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((c) => (
                      <ChangeRow
                        key={`${c.kind}${c.at}${eventName(c.new)}${eventName(c.old)}`}
                        n={changes.indexOf(c) + 1}
                        c={c}
                        d={data}
                        on={playingAt === changes.indexOf(c) + 1}
                        onShow={() => show(c, changes.indexOf(c) + 1)}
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

