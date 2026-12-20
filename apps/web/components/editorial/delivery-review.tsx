'use client'

/**
 * Review a delivered comp (fork): in the cut (the comp plays in its place
 * with a second of the cut either side), side by side, or as a wipe, against
 * the cut (the plate or temp that's there now) or the version before it.
 * The two pictures play together, frame for frame. Space plays, ← → step a
 * frame, 1 2 3 change the view. Notes on frames go on the comp's own page.
 */
import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import useSWR from 'swr'
import Link from 'next/link'
import { Check, ChevronLeft, ChevronRight, ExternalLink, Pause, Play, Repeat, X } from 'lucide-react'
import { api } from '@/lib/api'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { useQuickLookPref, useQuickLookSource } from '@/lib/quick-look-quality'
import { QualityPicker } from '@/components/editorial/quality-picker'
import { frameToSeconds, type EditImportSummary } from '@/lib/cue-sheet'
import { cn } from '@/lib/utils'
import {
  DELIVERY_STATUSES,
  deliveryStatus,
  versionLabel,
  headOf,
  type Delivery,
  type DeliveryStatus,
} from '@/lib/vfx-deliveries'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'

export type ReviewMode = 'cut' | 'side' | 'wipe'
type Against = 'cut' | 'previous'

export interface ReviewCut {
  assetId: string
  versionId?: string
  imp: Pick<EditImportSummary, 'fps' | 'start_frame'>
  sourceBase?: { fps: number; startFrames: number; sync?: number } | null
  /** The per-video nudge, frames. */
  offset?: number
}

function useStream(assetId: string | undefined, versionId: string | null | undefined) {
  const path = assetId ? `/assets/${assetId}/stream${versionId ? `?version_id=${versionId}` : ''}` : null
  const { data } = useSWR<{ url: string }>(path, (k: string) => api.get<{ url: string }>(k), { revalidateOnFocus: false })
  return data?.url ? (data.url.startsWith('/') ? `${API_URL}${data.url}` : data.url) : null
}

/** Put a picture at a time (never before its start). */
function moveTo(v: HTMLVideoElement | null, s: number) {
  if (v) v.currentTime = Math.max(0, s)
}

/** A player whose stream is hooked up once its picture is on the page: the
 *  dialog puts it there a moment after the first render (see ShotPreview). */
function usePlayerOn(src: string | null) {
  const [host, setHost] = React.useState<HTMLElement | null>(null)
  const { videoRef } = useVideoPlayer(host ? src : null, { detached: true, steady: true })
  return { videoRef, host, setHost }
}

export function DeliveryReview({
  projectId,
  delivery: d,
  previous,
  cut,
  canEdit,
  onStatus,
  onAlign,
  onPrev,
  onNext,
  onClose,
}: {
  projectId: string
  delivery: Delivery
  previous: Delivery | null
  /** The cut the shot is in; null: it isn't in the current cut. */
  cut: ReviewCut | null
  canEdit: boolean
  onStatus: (s: DeliveryStatus) => void
  /** Set (or with null, clear) the frames before the shot's first, by hand. */
  onAlign?: (head: number | null) => void
  onPrev?: () => void
  onNext?: () => void
  onClose: () => void
}) {
  const inCut = !!cut && d.record_in !== null && d.record_out !== null
  const [against, setAgainst] = React.useState<Against>(inCut ? 'cut' : 'previous')
  const [pickedMode, setMode] = React.useState<ReviewMode>(inCut ? 'cut' : 'side')
  const effAgainst: Against = against === 'cut' && !inCut ? 'previous' : against === 'previous' && !previous ? 'cut' : against
  const hasOther = effAgainst === 'cut' ? inCut : !!previous
  // "In the cut" needs the cut behind it.
  const mode: ReviewMode = pickedMode === 'cut' && effAgainst !== 'cut' ? 'side' : pickedMode
  const [wipe, setWipe] = React.useState(50)
  const [loop, setLoop] = React.useState(true)
  const [playing, setPlaying] = React.useState(false)

  const fps = d.fps || cut?.imp.fps || 24
  const f1 = 1 / fps
  const handles = d.handles ?? 0
  const cutLen = inCut ? d.record_out! - d.record_in! : null
  // The comp's first frame is `head` frames before the shot's: from its
  // length, its timecode or set by hand; when it can't be told, a guess the
  // editor can nudge (and keep), never assumed silently.
  const known = headOf(d)
  const [nudged, setNudged] = React.useState<number | null>(null)
  const head = nudged ?? known.head
  const compLen = d.frames ? d.frames * f1 : cutLen !== null ? (cutLen + 2 * handles) * f1 : 10
  // Comp time 0 is this far into the cut's video.
  const cutStart = inCut
    ? frameToSeconds(d.record_in! - head, cut!.imp, cut!.sourceBase) + (cut!.offset ?? 0) * f1
    : 0
  const shotIn = head * f1
  const shotOut = cutLen !== null ? (head + cutLen) * f1 : compLen
  const range: [number, number] =
    mode === 'cut' ? [Math.max(-cutStart, shotIn - 1), shotOut + 1] : [0, compLen]

  const [qualityPref, setQualityPref] = useQuickLookPref()
  const compQ = useQuickLookSource(useStream(d.asset_id, d.version_id), qualityPref)
  const compSrc = compQ.src
  const otherQ = useQuickLookSource(useStream(
    effAgainst === 'cut' ? cut?.assetId : previous?.asset_id,
    effAgainst === 'cut' ? cut?.versionId ?? null : previous?.version_id ?? null,
  ), qualityPref)
  const otherSrc = otherQ.src
  const comp = usePlayerOn(compSrc)
  const other = usePlayerOn(hasOther ? otherSrc : null)
  const compV = comp.videoRef
  const otherV = other.videoRef
  // Against the version before: lined up on the shot's first frame in each.
  const otherOffset = effAgainst === 'cut' ? cutStart : previous ? (headOf(previous).head - head) * f1 : 0
  const [t, setT] = React.useState(0)

  // What the loop below works with, kept current without reading refs in render.
  const live = React.useRef({ mode, range, otherOffset, loop, f1 })
  React.useEffect(() => {
    live.current = { mode, range, otherOffset, loop, f1 }
  })

  /** Where both pictures are, in comp seconds. */
  const seek = React.useCallback(
    (to: number) => {
      const { range: r, otherOffset: off } = live.current
      const x = Math.max(r[0], Math.min(r[1], to))
      moveTo(compV.current, x)
      moveTo(otherV.current, x + off)
      setT(x)
    },
    [compV, otherV],
  )

  const pause = React.useCallback(() => {
    compV.current?.pause()
    otherV.current?.pause()
    setPlaying(false)
  }, [compV, otherV])

  const play = React.useCallback(() => {
    const { range: r } = live.current
    if (t >= r[1] - live.current.f1 || t < r[0]) seek(r[0])
    void compV.current?.play().catch(() => {})
    void otherV.current?.play().catch(() => {})
    setPlaying(true)
  }, [compV, otherV, seek, t])

  // Playing: the master clock (the cut in the cut, else the comp) leads, the
  // other picture follows within a frame and a half.
  React.useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = () => {
      const { mode: m, range: r, otherOffset: off, loop: lp, f1: one } = live.current
      const lead = m === 'cut' ? otherV.current : compV.current
      const follow = m === 'cut' ? compV.current : otherV.current
      if (lead) {
        const now = m === 'cut' ? lead.currentTime - off : lead.currentTime
        if (follow) {
          const want = m === 'cut' ? now : now + off
          if (want >= 0 && Math.abs(follow.currentTime - want) > 1.5 * one) follow.currentTime = want
          if (follow.paused && want >= 0 && (m !== 'cut' || now < compLen)) void follow.play().catch(() => {})
        }
        setT(now)
        if (now >= r[1]) {
          if (lp) {
            seek(r[0])
          } else {
            pause()
            return
          }
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, compV, otherV, seek, pause, compLen])

  const step = (by: number) => {
    pause()
    seek(Math.round(t / f1 + by) * f1)
  }

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return
    if (e.key === ' ') {
      e.preventDefault()
      if (playing) pause()
      else play()
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      step(-1)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      step(1)
    } else if (e.key === '1' && inCut && effAgainst === 'cut') setMode('cut')
    else if (e.key === '2') setMode('side')
    else if (e.key === '3') setMode('wipe')
    else if (e.key === 'l' || e.key === 'L') setLoop((v) => !v)
  }

  // The scrub bar: press and drag anywhere on it.
  const bar = React.useRef<HTMLDivElement>(null)
  const scrubAt = (clientX: number) => {
    const box = bar.current?.getBoundingClientRect()
    if (!box) return
    const p = Math.max(0, Math.min(1, (clientX - box.left) / box.width))
    seek(range[0] + p * (range[1] - range[0]))
  }
  const span = range[1] - range[0] || 1
  const pct = (x: number) => `${((x - range[0]) / span) * 100}%`

  // The wipe line: drag across the picture.
  const stage = React.useRef<HTMLDivElement>(null)
  const wipeAt = (clientX: number) => {
    const box = stage.current?.getBoundingClientRect()
    if (!box) return
    setWipe(Math.max(0, Math.min(100, ((clientX - box.left) / box.width) * 100)))
  }

  const frame = Math.round(t / f1)
  const showComp = mode !== 'cut' || (t >= Math.max(0, shotIn) - f1 / 2 && t < Math.min(shotOut, compLen) - f1 / 2)
  const st = deliveryStatus(d.status)
  const otherName = effAgainst === 'cut' ? 'The cut' : versionLabel(previous?.version)
  const stacked = mode !== 'side'

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 animate-fade-in bg-black/70 backdrop-blur-sm" />
        <Dialog.Content
          onKeyDown={onKey}
          aria-describedby={undefined}
          tabIndex={-1}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            ;(e.currentTarget as HTMLElement | null)?.focus?.()
          }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[96dvh] w-[min(1280px,97vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-y-auto rounded-2xl border border-white/10 bg-[#141418] shadow-2xl outline-none"
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-4 py-2.5">
            <Dialog.Title className="font-mono text-sm text-white">
              {d.shot_id || 'Unmatched'} <span className="text-white/50">{versionLabel(d.version)}</span>
            </Dialog.Title>
            <span className="truncate text-xs text-white/40" title={d.name}>
              {d.name}
            </span>
            <span className={cn('rounded-full px-2 py-0.5 text-[11px]', st.className)}>{st.label}</span>
            <div className="ml-auto flex items-center gap-1">
              {compQ.variants.length > 1 && <QualityPicker pref={qualityPref} variants={compQ.variants} onPick={setQualityPref} />}
              {onPrev && (
                <button type="button" onClick={onPrev} className="rounded p-1 text-white/60 hover:bg-white/10 hover:text-white" aria-label="Previous delivery">
                  <ChevronLeft className="h-4 w-4" />
                </button>
              )}
              {onNext && (
                <button type="button" onClick={onNext} className="rounded p-1 text-white/60 hover:bg-white/10 hover:text-white" aria-label="Next delivery">
                  <ChevronRight className="h-4 w-4" />
                </button>
              )}
              <Dialog.Close className="rounded p-1 text-white/60 hover:bg-white/10 hover:text-white" aria-label="Close">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-xs">
            <Segmented
              value={mode}
              onChange={(m) => setMode(m as ReviewMode)}
              options={[
                { value: 'cut', label: 'In the cut', disabled: !(inCut && effAgainst === 'cut'), hint: '1' },
                { value: 'side', label: 'Side by side', hint: '2' },
                { value: 'wipe', label: 'Wipe', hint: '3' },
              ]}
            />
            <span className="text-white/40">against</span>
            <Segmented
              value={effAgainst}
              onChange={(a) => setAgainst(a as Against)}
              options={[
                { value: 'cut', label: 'The cut', disabled: !inCut },
                { value: 'previous', label: previous ? `${versionLabel(previous.version)}` : 'Previous version', disabled: !previous },
              ]}
            />
            {!inCut && <span className="text-white/40">Not in the current cut.</span>}
          </div>

          {inCut && (
            <AlignBar
              d={d}
              head={head}
              nudged={nudged !== null}
              unknown={!known.known}
              canEdit={canEdit && !!onAlign}
              onNudge={(by) => {
                pause()
                setNudged(Math.max(0, head + by))
              }}
              onKeep={() => {
                onAlign?.(head)
                setNudged(null)
              }}
              onClear={() => {
                onAlign?.(null)
                setNudged(null)
              }}
            />
          )}

          <div className="px-4 pt-3">
            <div
              ref={stage}
              className={cn('relative grid gap-2 overflow-hidden rounded-lg bg-black', stacked ? 'grid-cols-1' : 'grid-cols-2')}
              onPointerDown={(e) => {
                if (mode !== 'wipe') return
                ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
                wipeAt(e.clientX)
              }}
              onPointerMove={(e) => {
                if (mode === 'wipe' && e.buttons === 1) wipeAt(e.clientX)
              }}
            >
              <div ref={other.setHost} className={cn('relative aspect-video', stacked && 'col-start-1 row-start-1')}>
                <video ref={otherV} muted={mode !== 'cut'} playsInline className="h-full w-full object-contain" onLoadedMetadata={() => seek(t)} />
                <Label side={mode === 'side' ? 'left' : mode === 'wipe' ? 'right' : 'none'}>{otherName}</Label>
                {!hasOther && (
                  <div className="absolute inset-0 grid place-items-center text-xs text-white/40">Nothing to compare against</div>
                )}
              </div>
              <div
                ref={comp.setHost}
                className={cn('relative aspect-video', stacked && 'col-start-1 row-start-1')}
                style={{
                  opacity: showComp ? 1 : 0,
                  clipPath: mode === 'wipe' ? `inset(0 ${100 - wipe}% 0 0)` : undefined,
                }}
              >
                <video ref={compV} muted playsInline className="h-full w-full object-contain" onLoadedMetadata={() => seek(t)} />
                <Label side={mode === 'side' ? 'right' : mode === 'wipe' ? 'left' : 'none'}>{versionLabel(d.version)}</Label>
              </div>
              {mode === 'wipe' && (
                <div className="pointer-events-none absolute inset-y-0 w-px bg-white/80" style={{ left: `${wipe}%` }} />
              )}
              {mode === 'cut' && (
                <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white/80">
                  {showComp ? versionLabel(d.version) : 'The cut'}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3 px-4 py-3">
            <button
              type="button"
              onClick={() => (playing ? pause() : play())}
              className="grid h-8 w-8 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20"
              aria-label={playing ? 'Pause' : 'Play'}
            >
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>
            <div
              ref={bar}
              className="relative h-7 flex-1 cursor-pointer touch-none rounded bg-white/5"
              onPointerDown={(e) => {
                ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
                pause()
                scrubAt(e.clientX)
              }}
              onPointerMove={(e) => {
                if (e.buttons === 1) scrubAt(e.clientX)
              }}
            >
              {/* The shot as cut; the rest is handles (or the cut around it). */}
              <div className="absolute inset-y-0 bg-accent-muted" style={{ left: pct(shotIn), width: `calc(${pct(shotOut)} - ${pct(shotIn)})` }} />
              <div className="absolute inset-y-0 w-0.5 bg-white" style={{ left: pct(t) }} />
            </div>
            <span className="w-36 text-right font-mono text-[11px] tabular-nums text-white/60">
              {mode === 'cut' && (t < 0 || t >= compLen) ? 'cut' : `frame ${frame}`}
              {cutLen !== null && <span className="text-white/35"> · shot {head}–{head + cutLen}</span>}
            </span>
            <button
              type="button"
              onClick={() => setLoop((v) => !v)}
              className={cn('rounded p-1.5', loop ? 'bg-white/15 text-white' : 'text-white/50 hover:text-white')}
              aria-label="Loop"
              title="Loop (L)"
            >
              <Repeat className="h-4 w-4" />
            </button>
          </div>

          <div className="grid gap-3 border-t border-white/10 px-4 py-3 text-xs sm:grid-cols-[1fr_auto]">
            <ul className="space-y-1">
              {d.checks.map((c, i) => (
                <li key={i} className="flex gap-1.5">
                  <span className={cn('w-3 shrink-0', c.ok === true ? 'text-emerald-400' : c.ok === false ? 'text-amber-400' : 'text-white/30')}>
                    {c.ok === true ? '✓' : c.ok === false ? '!' : '·'}
                  </span>
                  <span className="text-white/70">{c.text}</span>
                </li>
              ))}
            </ul>
            <div className="flex flex-col items-start gap-2 sm:items-end">
              {canEdit && (
                <div className="flex flex-wrap gap-1">
                  {DELIVERY_STATUSES.map((s) => (
                    <button
                      key={s.value}
                      type="button"
                      onClick={() => onStatus(s.value)}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2.5 py-1',
                        d.status === s.value ? s.className : 'bg-white/5 text-white/60 hover:bg-white/10',
                      )}
                    >
                      {d.status === s.value && <Check className="h-3 w-3" />}
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
              <Link
                href={`/projects/${projectId}/assets/${d.asset_id}`}
                target="_blank"
                className="inline-flex items-center gap-1 text-white/60 hover:text-white"
              >
                Notes on frames <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

const ALIGN_WHY: Record<string, string> = {
  short: 'it’s shorter than the shot',
  ambiguous: 'its extra frames could be at either end',
  unknown: 'its length isn’t known yet',
}

/** Where the shot starts in the comp, how that was told, and a nudge (fork). */
function AlignBar({
  d,
  head,
  nudged,
  unknown,
  canEdit,
  onNudge,
  onKeep,
  onClear,
}: {
  d: Delivery
  head: number
  nudged: boolean
  unknown: boolean
  canEdit: boolean
  onNudge: (by: number) => void
  onKeep: () => void
  onClear: () => void
}) {
  const how = d.alignment?.how ?? 'unknown'
  const text = nudged
    ? `Shot starts at frame ${head} of the comp (nudged).`
    : unknown
      ? `Can’t tell where the shot starts in this comp: ${ALIGN_WHY[how] ?? ALIGN_WHY.unknown}. Showing it from frame ${head}; nudge until it lines up.`
      : how === 'no_handles'
        ? 'Delivered with no handles: its first frame is the shot’s first.'
        : how === 'timecode'
          ? `Lined up by its timecode (it starts at ${d.start_tc}): the shot starts at frame ${head}.`
          : how === 'manual'
            ? `Lined up by hand: the shot starts at frame ${head}.`
            : `Lined up by its handles: the shot starts at frame ${head}.`
  const btn = 'rounded px-1.5 py-0.5 text-white/70 hover:bg-white/10 hover:text-white'
  return (
    <div className={cn('mx-4 mt-3 flex flex-wrap items-center gap-2 rounded-md px-2.5 py-1.5 text-xs', unknown && !nudged ? 'bg-amber-500/15 text-amber-200' : 'bg-white/5 text-white/60')}>
      <span className="min-w-0 flex-1">{text}</span>
      <button type="button" className={btn} onClick={() => onNudge(-1)} aria-label="Shot starts a frame earlier in the comp">−1</button>
      <button type="button" className={btn} onClick={() => onNudge(1)} aria-label="Shot starts a frame later in the comp">+1</button>
      {canEdit && nudged && (
        <button type="button" className={cn(btn, 'text-white')} onClick={onKeep}>Keep</button>
      )}
      {canEdit && !nudged && how === 'manual' && (
        <button type="button" className={btn} onClick={onClear}>Undo</button>
      )}
    </div>
  )
}

function Label({ side, children }: { side: 'left' | 'right' | 'none'; children: React.ReactNode }) {
  if (side === 'none') return null
  return (
    <span
      className={cn(
        'pointer-events-none absolute top-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white/80',
        side === 'left' ? 'left-2' : 'right-2',
      )}
    >
      {children}
    </span>
  )
}

function Segmented({
  value,
  options,
  onChange,
}: {
  value: string
  options: { value: string; label: string; disabled?: boolean; hint?: string }[]
  onChange: (v: string) => void
}) {
  return (
    <div className="inline-flex rounded-md bg-white/5 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          title={o.hint ? `${o.label} (${o.hint})` : o.label}
          className={cn(
            'rounded px-2 py-1 disabled:opacity-30',
            value === o.value ? 'bg-white/15 text-white' : 'text-white/60 hover:text-white',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
