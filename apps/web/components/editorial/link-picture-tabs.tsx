'use client'

/**
 * A tracker link's Picture changes and Cut list tabs (fork): read only, the
 * same players and list as the project's own pages, fed from the link.
 */
import { CutTimeline, type TimelineFx } from '@/components/editorial/cut-timeline'
import { KIND_COLOR, opticalName, opticalRows, opticalSrc } from '@/lib/opticals'
import { playSection } from '@/lib/play-section'
import { shotAt, shotsTouched } from '@/lib/shot-at'
import type { OpticalsList, VfxPlates } from '@/lib/cue-sheet'
import { revealIn, useHandsOn } from '@/lib/scroll-follow'
import * as React from 'react'
import { Loader2 } from 'lucide-react'
import { API_URL } from '@/lib/auth-transport'
import { timecode } from '@/lib/cue-sheet'
import { cutLabel, type CutInfo } from '@/lib/edit-history'
import { DIFF_KIND, type CutDiff, type DiffChange, type DiffKind } from '@/lib/cut-diff'
import { LinkError, linkFetch } from '@/lib/tracker-links'
import { makeHeads } from '@/lib/play-heads'
import { ChangeMap, type BarMarker } from '@/components/editorial/change-map'
import { CHANGE_COLS, ChangeRow, Chip } from '@/components/editorial/change-rows'
import { StageGrip, useStageHeight } from '@/lib/stage-height'
import { linksOf } from '@/lib/twin-links'
import { NO_MAP, TwinPlayer, type TwinHandle, type TwinSide } from '@/components/editorial/twin-player'
import { MarkPlayer, type MarkPlayerHandle } from '@/components/editorial/mark-player'
import { cn, formatTimecode } from '@/lib/utils'
import { TranscriptReader, type ReaderLine } from '@/components/review/transcript-reader'

const abs = (url: string) => (url.startsWith('/') ? `${API_URL}${url}` : url)

function useLink<T>(token: string, path: string) {
  const [data, setData] = React.useState<T | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  React.useEffect(() => {
    let alive = true
    linkFetch<T>(token, path)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(e instanceof LinkError ? e.message : "Couldn't load"))
    return () => {
      alive = false
    }
  }, [token, path])
  return { data, error }
}

/** This cut against the one before it, both playing side by side. */
export function LinkChangesTab({ token }: { token: string }) {
  const { data, error } = useLink<CutDiff>(token, '/changes')
  const { data: oldStream } = useLink<{ url: string }>(token, '/changes-stream?side=old')
  const { data: newStream } = useLink<{ url: string }>(token, '/changes-stream?side=new')
  const [filter, setFilter] = React.useState<DiffKind | null>(null)
  const [playingAt, setPlayingAt] = React.useState<number | null>(null)
  const [heads] = React.useState(makeHeads)
  const twin = React.useRef<TwinHandle>(null)
  const barMarker = React.useRef<BarMarker>(null)
  // The pictures' height, dragged by the handle under the change map (fork).
  const [stageH, setStageH] = useStageHeight('link-changes')
  const stageRef = React.useRef<HTMLDivElement>(null)
  // Bumped to zoom the map in on a change picked from the list (fork).
  const [zoomTick, setZoomTick] = React.useState(0)
  // Gang (fork): the change map's switch, which the players' own bars follow too.
  const [gang, setGang] = React.useState(true)
  const links = React.useMemo(() => linksOf(data), [data])

  if (error) return <p className="text-sm text-status-error">{error}</p>
  if (!data) return <p className="flex items-center gap-2 text-sm text-text-tertiary"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
  if (data.missing?.length) return <p className="text-sm text-text-tertiary">One of the cuts has no picture in its AAF to compare.</p>

  const changes = Array.isArray(data.changes) ? data.changes : []
  const shown = changes.filter((c) => (filter ? c.kind === filter : true))
  const side = (c: CutDiff['from'], shots: TwinSide['shots'], url: string | undefined): TwinSide => ({
    assetId: c.asset_id, versionId: c.version_id, label: cutLabel(c as unknown as CutInfo).title,
    fps: c.fps || 24, startFrame: c.start_frame || 0, frameOffset: c.frame_offset ?? 0, shots,
    src: url ? abs(url) : null,
  })
  const show = (c: DiffChange, n: number, at?: { old: number | null; new: number | null }, start = true) => {
    setPlayingAt(n)
    if (!at) setZoomTick((t) => t + 1)
    const newRec = c.new?.rec_in ?? c.at
    const oldRec = c.old?.rec_in ?? c.at - (c.shift || 0)
    twin.current?.go(at?.old ?? oldRec, at?.new ?? newRec, start, {
      old: c.old ? { in: c.old.rec_in, out: c.old.rec_out } : { in: oldRec, out: oldRec },
      new: c.new ? { in: c.new.rec_in, out: c.new.rec_out } : { in: newRec, out: newRec },
    }, !!at)
  }
  return (
    <div>
      <p className="text-sm text-text-secondary">
        <span className="text-text-primary">{cutLabel(data.to as unknown as CutInfo).title}</span> against{' '}
        <span className="text-text-primary">{cutLabel(data.from as unknown as CutInfo).title}</span>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {(Object.keys(DIFF_KIND) as DiffKind[])
          .filter((k) => data.counts[k])
          .map((k) => (
            <Chip key={k} on={filter === k} className={DIFF_KIND[k].className} onClick={() => setFilter(filter === k ? null : k)}>
              {data.counts[k]} {DIFF_KIND[k].label.toLowerCase()}
            </Chip>
          ))}
        <span className="text-xs text-text-tertiary">· {data.counts.unchanged ?? 0} events the same</span>
      </div>
      <div ref={stageRef} className="mt-3 pb-2 pt-1">
        <TwinPlayer
          ref={twin}
          barMarker={data.map ? barMarker : undefined}
          stageHeight={stageH}
          from={side(data.from, data.map?.old.shots, oldStream?.url)}
          to={side(data.to, data.map?.new.shots, newStream?.url)}
          marks={{ old: shown.map((c) => c.old?.rec_in ?? c.at - (c.shift || 0)), new: shown.map((c) => c.new?.rec_in ?? c.at) }}
          onRecs={heads.set}
                  gang={gang ? data.sync ?? NO_MAP : null}
          links={links}
        />
        <ChangeMap
          barMarker={barMarker}
          onUnmark={() => {
            const c = playingAt ? changes[playingAt - 1] : null
            const old = c ? c.at - (c.shift || 0) : 0
            twin.current?.setRange({
              old: c ? { in: c.old?.rec_in ?? old, out: c.old?.rec_out ?? old } : null,
              new: c ? { in: c.new?.rec_in ?? c.at, out: c.new?.rec_out ?? c.at } : null,
            })
          }}
          data={data}
          shown={shown}
          picked={playingAt ? changes[playingAt - 1] ?? null : null}
          onPickAt={(c, at) => show(c, changes.indexOf(c) + 1, at, twin.current?.isPlaying() ?? false)}
          onScrubEnd={() => twin.current?.scrubEnd()}
          onPick={(c) => show(c, changes.indexOf(c) + 1)}
          heads={heads}
          onScrub={(o, n, by) => twin.current?.scrub(o, n, by)}
                  zoomTick={zoomTick}
                  gang={gang}
                  onGang={setGang}
                  onMark={(o, n) => twin.current?.mark({ old: o && { in: o[0], out: o[1] }, new: n && { in: n[0], out: n[1] } })}
        />
        <StageGrip target={() => stageRef.current?.querySelector('[data-stage]')} onChange={setStageH} className="mt-1" />
      </div>
      {changes.length === 0 ? (
        <p className="mt-6 text-sm text-text-tertiary">The picture is the same in both cuts.</p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="bg-bg-secondary text-left text-[11px] uppercase tracking-wide text-text-tertiary">
              <tr>
                <th className="px-3 py-2">#</th>
                {CHANGE_COLS.map((k) => (
                  <th key={k} className="px-3 py-2">
                    {({ change: 'Change', new: 'New cut', clip: 'Clip', was: 'Was', trim: 'Trim', shift: 'Shift', vfx: 'VFX', music: 'Music' } as Record<string, string>)[k]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => {
                const n = changes.indexOf(c) + 1
                return <ChangeRow key={n} n={n} c={c} d={data} on={playingAt === n} onShow={() => show(c, n)} cols={CHANGE_COLS} />
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

type CutList = {
  import: {
    fps: number
    start_frame: number
    sequence_name: string
    clock_start: number
    clock_fps: number
    offset: number
    picture_fx?: { dissolves: [number, number][]; fades: [number, number, 'in' | 'out'][] }
    opticals?: OpticalsList
    vfx_plates?: VfxPlates[]
  } | null
  cut?: { asset_id: string; name: string }
  cuts: { frame: number; t: number; clip: string; src: number | null; src_fps: number | null }[]
}

/** Every picture cut in the AAF, with the cut to play. */
export function LinkCutListTab({ token }: { token: string }) {
  const { data, error } = useLink<CutList>(token, '/cutlist')
  const { data: stream, error: streamError } = useLink<{ url: string }>(token, '/cut-stream')
  const [current, setCurrent] = React.useState<number | null>(null)
  // Cut list | Opticals (fork), as in the cut's own Cut list.
  const [view, setView] = React.useState<'cuts' | 'opticals'>('cuts')
  const player = React.useRef<MarkPlayerHandle>(null)
  const listRef = React.useRef<HTMLDivElement>(null)
  // Following the playhead waits while a finger is on the list (fork).
  const handsOn = useHandsOn(listRef)
  const timelineCtl = React.useRef<{ zoom: (dir: 1 | -1) => void; whole: () => void } | null>(null)
  const imp = data?.import ?? null
  const cuts = React.useMemo(() => data?.cuts ?? [], [data])
  const fps = imp?.fps || 24
  // Record frames to seconds of the video, as the server places the cuts.
  const tOf = React.useCallback(
    (frame: number) => (imp ? Math.max(0, (frame - imp.clock_start) / imp.clock_fps) + imp.offset / imp.clock_fps : 0),
    [imp],
  )
  const rows = React.useMemo(() => (imp ? opticalRows(imp.opticals?.rows ?? [], imp.vfx_plates ?? []) : []), [imp])
  const list = view === 'cuts' ? cuts.map((c) => c.t) : rows.map((o) => tOf(o.in))
  const [focus, setFocus] = React.useState<{ a: number; b: number; key: number } | null>(null)
  const goTo = (i: number, move = true) => {
    if (i < 0 || i >= list.length) return
    setCurrent(i)
    setFocus(null)
    if (move) player.current?.seek(list[i] + 0.5 / fps)
    requestAnimationFrame(() => revealIn(listRef.current, listRef.current?.querySelector(`[data-cut-row="${i}"]`)))
  }
  // Double-click a row (fork): the timeline zooms to it, lit, and it plays.
  const playRow = (i: number) => {
    if (i < 0 || i >= list.length) return
    goTo(i, false)
    const a = view === 'cuts' ? cuts[i].t : tOf(rows[i].in)
    const b = view === 'cuts' ? cuts[i + 1]?.t ?? a + 4 : tOf(rows[i].out)
    setFocus((f) => ({ a, b, key: (f?.key ?? 0) + 1 }))
    playSection(player.current?.video(), (t) => player.current?.seek(t), a, b, fps)
  }
  const at = (t: number) => {
    let i = -1
    for (let k = 0; k < cuts.length && cuts[k].t <= t + 1e-4; k++) i = k
    return i
  }
  // I and O (fork): the head or the tail (its last frame) of the row picked,
  // or of the shot playing when none is.
  const toEdge = (end: boolean) => {
    const cutT = cuts.map((c) => c.t)
    let s: [number, number] | null = null
    if (current !== null && view === 'opticals' && rows[current]) s = [tOf(rows[current].in), tOf(rows[current].out)]
    else {
      const i = current !== null && view === 'cuts' ? current : shotAt(cutT, player.current?.time() ?? 0)
      if (i >= 0 && i < cutT.length) s = [cutT[i], cutT[i + 1] ?? player.current?.duration() ?? cutT[i] + 1]
    }
    if (!s) return
    player.current?.video()?.pause()
    player.current?.seek(end ? Math.max(s[0], s[1] - 1 / fps) + 0.5 / fps : s[0] + 0.5 / fps)
  }
  const goToRef = React.useRef(goTo)
  const edgeRef = React.useRef(toEdge)
  React.useEffect(() => {
    goToRef.current = goTo
    edgeRef.current = toEdge
  })
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'ArrowDown') { e.preventDefault(); goToRef.current(current === null ? 0 : current + 1) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); goToRef.current(current === null ? 0 : current - 1) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); player.current?.step(1) }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); player.current?.step(-1) }
      else if (e.key === ' ') { e.preventDefault(); setFocus(null); player.current?.toggle() }
      else if (e.key === 'i' || e.key === 'I') { e.preventDefault(); edgeRef.current(false) }
      else if (e.key === 'o' || e.key === 'O') { e.preventDefault(); edgeRef.current(true) }
      else if (e.key === '=' || e.key === '+') { e.preventDefault(); timelineCtl.current?.zoom(1) }
      else if (e.key === '-') { e.preventDefault(); timelineCtl.current?.zoom(-1) }
      else if (e.key === '\\') { e.preventDefault(); timelineCtl.current?.whole() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [current])
  const fx = React.useMemo<TimelineFx | undefined>(() => {
    const pf = imp?.picture_fx
    if (!pf) return undefined
    return {
      dissolves: pf.dissolves.map(([a, b]) => [tOf(a), tOf(b)] as [number, number]),
      fades: pf.fades.map(([a, b, k]) => [tOf(a), tOf(b), k] as [number, number, 'in' | 'out']),
    }
  }, [imp, tOf])
  const hot = React.useMemo(
    () =>
      view === 'opticals'
        ? shotsTouched(cuts.map((c) => c.t), rows.filter((o) => o.kind !== 'vfx').map((o) => [tOf(o.in), tOf(o.out)] as [number, number]))
        : undefined,
    [view, cuts, rows, tOf],
  )
  const playerTime = React.useCallback(() => player.current?.time() ?? 0, [])
  const playerDuration = React.useCallback(() => player.current?.duration() ?? 0, [])

  if (error) return <p className="text-sm text-status-error">{error}</p>
  if (!data) return <p className="flex items-center gap-2 text-sm text-text-tertiary"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
  if (!imp) return <p className="text-sm text-text-tertiary">No AAF for this cut yet.</p>

  const recTc = (t: number) => timecode(imp.clock_start + Math.floor(t * imp.clock_fps + 1e-6) - imp.offset, fps)
  const srcTc = (i: number, t: number) => {
    const c = cuts[i]
    if (c.src === null) return null
    const sf = c.src_fps || fps
    const into = Math.floor((t - c.t) * fps + 1e-6)
    return timecode(c.src + Math.round((into * sf) / fps), Math.round(sf))
  }
  const names = cuts.map((c) => c.clip)
  const ranges =
    view === 'cuts'
      ? cuts.map((c, i) => ({ id: String(i), t_in: c.t, t_out: cuts[i + 1]?.t ?? c.t + 4, label: `Cut ${i + 1}${c.clip ? ` · ${c.clip}` : ''}` }))
      : rows.map((o, i) => ({ id: String(i), t_in: tOf(o.in), t_out: tOf(o.out), label: `${o.kind === 'vfx' ? o.clip : o.fx.map((f) => f.label).join(', ')}` }))
  return (
    <div className="flex flex-col gap-3 lg:flex-row">
      <div className="min-w-0 lg:flex-1">
        {streamError && <p className="mb-2 text-sm text-status-error">{streamError}</p>}
        <MarkPlayer
          ref={player}
          assetId=""
          versionId={undefined}
          src={stream?.url ? abs(stream.url) : null}
          fps={fps}
          tc={recTc}
          marks={{ in: null, out: null }}
          onMarks={() => {}}
          noMarks
          ticks
          zoomable
          onTime={(t) => {
            if (view !== 'cuts') return
            const i = at(t)
            if (i < 0 || i === current) return
            setCurrent(i)
            if (!handsOn()) revealIn(listRef.current, listRef.current?.querySelector(`[data-cut-row="${i}"]`))
          }}
          maxHeight="max-h-[38vh] lg:max-h-[calc(100vh-22rem)]"
          ranges={ranges}
          picked={current === null ? null : String(current)}
          onPick={(id) => goTo(Number(id))}
          info={(t) => {
            const i = at(t)
            if (i < 0) return null
            const s = srcTc(i, t)
            return (
              <span className="rounded bg-black/65 px-2 py-0.5 text-[12px] text-white">
                {cuts[i].clip || 'Clip'}
                {s && <span className="ml-2 font-mono text-white/70">{s}</span>}
              </span>
            )
          }}
          action={<span className="text-[11px] text-text-tertiary max-sm:hidden">↑/↓ row to row · double-click a row to play it · I/O its head and tail · ←/→ a frame · Space play · −/= zoom</span>}
        />
        {/* The chunky timeline, zoomable, with dissolves and fades (fork). */}
        <CutTimeline
          cuts={cuts.map((c) => c.t)}
          names={names}
          picked={view === 'cuts' ? current : null}
          onPick={(i) => {
            setView('cuts')
            goTo(i)
          }}
          onSeek={(t) => player.current?.seek(t)}
          time={playerTime}
          duration={playerDuration}
          fx={fx}
          controls={timelineCtl}
          focus={focus}
          lit={view === 'opticals' && current !== null && rows[current] ? [tOf(rows[current].in), tOf(rows[current].out)] : null}
          hot={hot}
        />
      </div>
      <div className="flex min-h-0 flex-col lg:w-[460px] lg:flex-none">
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-border bg-bg-secondary p-0.5" role="tablist" aria-label="Cut list view">
            {(['cuts', 'opticals'] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={view === v}
                onClick={() => {
                  setView(v)
                  setCurrent(null)
                }}
                className={cn('rounded-md px-3 py-1 text-sm font-semibold', view === v ? 'bg-bg-tertiary text-text-primary' : 'text-text-tertiary hover:text-text-secondary')}
              >
                {v === 'cuts' ? `Cut list · ${cuts.length.toLocaleString()}` : `Opticals · ${rows.length.toLocaleString()}`}
              </button>
            ))}
          </div>
        </div>
        {view === 'opticals' && imp.opticals?.standard_framing && (
          <p className="mt-1.5 text-[11px] text-text-tertiary">
            {imp.opticals.standard_count.toLocaleString()} clips at the standard reframe ({imp.opticals.standard_framing}) aren&apos;t listed.
          </p>
        )}
        <div ref={listRef} className="mt-2 max-h-[60dvh] touch-pan-y overflow-y-auto overscroll-contain rounded-xl border border-border lg:max-h-[calc(100vh-14rem)]">
          {view === 'cuts'
            ? cuts.map((c, i) => (
                <button
                  key={`${c.frame}-${i}`}
                  type="button"
                  data-cut-row={i}
                  onClick={() => goTo(i)}
                  onDoubleClick={() => playRow(i)}
                  className={cn(
                    'flex w-full select-none items-center gap-3 border-b border-border px-3 py-1.5 text-left text-sm last:border-b-0',
                    current === i ? 'bg-accent-muted' : 'hover:bg-bg-hover',
                  )}
                >
                  <span className="w-10 shrink-0 text-xs text-text-tertiary">{i + 1}</span>
                  <span className="shrink-0 font-mono text-xs text-text-secondary">{timecode(c.frame, fps)}</span>
                  <span className="min-w-0 flex-1 truncate text-text-primary">{c.clip || '—'}</span>
                  {c.src !== null && <span className="shrink-0 font-mono text-[11px] text-text-tertiary">{timecode(c.src, Math.round(c.src_fps || fps))}</span>}
                </button>
              ))
            : rows.length === 0
              ? <p className="p-3 text-sm text-text-tertiary">No opticals on the video tracks.</p>
              : rows.map((o, i) => (
                  <button
                    key={`${o.track}-${o.in}-${o.kind}-${i}`}
                    type="button"
                    data-cut-row={i}
                    onClick={() => goTo(i)}
                    onDoubleClick={() => playRow(i)}
                    className={cn(
                      'flex w-full select-none items-start gap-3 border-b border-border px-3 py-1.5 text-left text-sm last:border-b-0',
                      current === i ? 'bg-accent-muted' : 'hover:bg-bg-hover',
                    )}
                  >
                    <span className="mt-0.5 w-8 shrink-0 text-xs text-text-tertiary">{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="font-mono text-xs text-text-primary">{timecode(o.in, fps)}</span>
                        {o.kind !== 'vfx' && <span className="text-[11px] text-text-tertiary">{o.track}</span>}
                        <span className="text-[11px] text-text-tertiary">{o.out - o.in}f</span>
                        <span className={cn('min-w-0 flex-1 truncate text-xs', o.kind === 'vfx' ? 'font-semibold text-fuchsia-200' : 'text-text-secondary', !o.clip && 'italic')}>
                          {opticalName(o)}
                        </span>
                        {opticalSrc(o, fps) && <span className="shrink-0 font-mono text-[11px] text-text-tertiary">{opticalSrc(o, fps)}</span>}
                      </span>
                      <span className={cn('mt-1 flex gap-1', o.kind === 'vfx' ? 'flex-col items-start' : 'flex-wrap')}>
                        {o.fx.map((f, k) => (
                          <span key={k} className={cn('inline-flex items-center gap-1 rounded px-1.5 py-px text-[11px]', KIND_COLOR[o.kind])}>
                            <span className="font-medium">{f.label}</span>
                            {f.settings && <span className="opacity-80">{f.settings}</span>}
                          </span>
                        ))}
                      </span>
                    </span>
                  </button>
                ))}
        </div>
      </div>
    </div>
  )
}


/** The cut's transcript to read along with it (fork): read only. */
export function LinkTranscriptTab({ token }: { token: string }) {
  const { data, error } = useLink<{ cut: { asset_id: string; name: string } | null; segments: ReaderLine[] }>(token, '/transcript')
  const { data: stream, error: streamError } = useLink<{ url: string }>(token, '/cut-stream')
  const player = React.useRef<MarkPlayerHandle>(null)
  const [now, setNow] = React.useState(0)
  React.useEffect(() => {
    const id = window.setInterval(() => setNow(player.current?.time() ?? 0), 250)
    return () => window.clearInterval(id)
  }, [])
  if (error) return <p className="text-sm text-status-error">{error}</p>
  if (!data) return <p className="flex items-center gap-2 text-sm text-text-tertiary"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
  if (!data.cut) return <p className="text-sm text-text-tertiary">No cut to show yet.</p>
  return (
    <div className="flex flex-col gap-3 lg:flex-row">
      <div className="min-w-0 lg:flex-1">
        {streamError && <p className="mb-2 text-sm text-status-error">{streamError}</p>}
        <MarkPlayer
          ref={player}
          assetId=""
          versionId={undefined}
          src={stream?.url ? abs(stream.url) : null}
          fps={24}
          tc={(t) => formatTimecode(t)}
          marks={{ in: null, out: null }}
          onMarks={() => {}}
          noMarks
          ranges={[]}
          picked={null}
          onPick={() => {}}
          maxHeight="max-h-[40vh] lg:max-h-[calc(100vh-16rem)]"
        />
      </div>
      <TranscriptReader
        className="h-[55dvh] lg:h-[calc(100vh-12rem)] lg:w-[460px] lg:flex-none"
        lines={data.segments}
        now={now}
        onSeek={(t) => player.current?.seek(t + 0.01, true)}
      />
    </div>
  )
}
