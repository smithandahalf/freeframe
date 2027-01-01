'use client'

/**
 * A cue's music under the picture (fork): its waveform where the cut plays
 * it (each piece in its place, gaps where it's cut), its level as cut drawn
 * over it, and what you hear: the cut's sound, the music on its own as cut,
 * or the music with no fades. Temp plays unless there's only a master.
 */
import * as React from 'react'
import useSWR from 'swr'
import { AlertTriangle, Check, Loader2, Music, Pause, Play } from 'lucide-react'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import {
  HEAR_LABEL,
  PEAKS_PER_SEC,
  levelAt,
  loadMusic, musicKey, watchPeaks,
  matchCheck,
  useCueAudio,
  type Clock,
  type CuePlay,
  type Hear,
  type LoadedMusic,
} from '@/lib/music-solo'

type Slot = 'temp' | 'master'

function scrubClock(clock: Clock, bounds: DOMRect, x: number, from: number, length: number) {
  const fraction = Math.max(0, Math.min(1, (x - bounds.left) / Math.max(1, bounds.width)))
  clock.currentTime = from + fraction * length
}

export function useCuePlay(assetId: string, cueId: string | null) {
  return useSWR<CuePlay>(cueId ? `/assets/${assetId}/cue-sheet/cues/${cueId}/play` : null, (k: string) => api.get<CuePlay>(k))
}

/** The music file for a cue, loaded and decoded, with what went wrong. */
function useMusic(assetId: string, play: CuePlay | undefined, slot: Slot | null) {
  const [state, setState] = React.useState<{ key: string; music: LoadedMusic | null; error: string | null } | null>(null)
  const file = slot && play?.files[slot]
  const key = play && slot && file ? musicKey(assetId, play.source_name, slot, file.name, file.at) : null
  const [preview, setPreview] = React.useState<{key: string; peaks: Float32Array} | null>(null)
  React.useEffect(() => {
    if (!key || !play || !slot) return
    let gone = false
    const unsubscribe = watchPeaks(key, peaks => setPreview({ key, peaks }))
    void (async () => {
      try {
        const q = new URLSearchParams({ source_name: play.source_name, slot })
        const f = await api.get<{ url: string; link: boolean }>(`/assets/${assetId}/cue-sheet/music-file?${q}`)
        if (f.link) throw new Error('That music is a link, not a file here: it can only be opened, not played with the picture.')
        if (gone) return
        const music = await loadMusic(key, f.url)
        if (!gone) setState({ key, music, error: null })
      } catch (err) {
        if (!gone) setState({ key, music: null, error: err instanceof Error ? err.message : "Couldn't play that file" })
      }
    })()
    return () => {
      unsubscribe()
      gone = true
    }
  }, [assetId, key, play, slot])
  const result = state?.key === key ? state : null
  const wave = result ? result.music : preview?.key === key ? preview : null
  return { music: result?.music ?? null, error: result?.error, wave }
}

export function MusicStrip({
  assetId,
  cueId,
  clock,
  secOf,
  view,
  hear,
  onHear,
  muted,
  onReady,
  className,
  noCut = false,
  scrub,
  padX = '',
}: {
  assetId: string
  cueId: string
  /** What the music plays in step with: the video, or a clock of its own. */
  clock: Clock | null
  /** A record frame's time on the clock. */
  secOf: (rec: number) => number
  /** The stretch shown, in the clock's seconds (lined up with the bar above). */
  view: { from: number; length: number }
  hear: Hear
  onHear: (h: Hear) => void
  muted: boolean
  /** Whether the music is ready to be heard (the picture's sound goes off). */
  onReady?: (ready: boolean) => void
  className?: string
  /** No picture here (the cue sheet's row preview): no "Cut sound". */
  noCut?: boolean
  /** The player's own scrubbing (fork, hooks/use-scrub): press and drag to
   *  scrub, as on the bar above. Without it, the strip scrubs its clock. */
  scrub?: React.DOMAttributes<HTMLDivElement>
  /** Side padding for the lines under the waveform (the waveform itself runs
   *  edge to edge, lined up with the bar above). */
  padX?: string
}) {
  const { data: play } = useCuePlay(assetId, cueId)
  const [picked, setPicked] = React.useState<Slot | null>(null)
  const slots: Slot[] = play ? (['temp', 'master'] as Slot[]).filter((s) => play.files?.[s]) : []
  // Temp unless there's only a master (fork): masters come late.
  const slot: Slot | null = picked && slots.includes(picked) ? picked : slots[0] ?? null
  const { music, error, wave } = useMusic(assetId, play, slot)
  const ready = !!(music && play?.placed)
  React.useEffect(() => {
    onReady?.(ready)
  }, [ready, onReady])
  useCueAudio({ clock, music: ready ? music : null, play: play ?? null, hear, muted, secOf })
  const check = React.useMemo(() => (play && music ? matchCheck(play, music) : null), [play, music])

  // The playhead, moved without rendering.
  const head = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (!clock) return
    let raf = 0
    const tick = () => {
      const el = head.current
      if (el) el.style.left = `${Math.max(0, Math.min(100, ((clock.currentTime - view.from) / view.length) * 100))}%`
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [clock, view.from, view.length])

  // Press and drag to scrub (fork), when the player doesn't bring its own.
  const seekAt = (el: Element, x: number) => {
    if (!clock) return
    scrubClock(clock, el.getBoundingClientRect(), x, view.from, view.length)
  }
  const own: React.DOMAttributes<HTMLDivElement> = {
    onPointerDown: (e) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      seekAt(e.currentTarget, e.clientX)
    },
    onPointerMove: (e) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) seekAt(e.currentTarget, e.clientX)
    },
  }

  const noFile = play && slots.length === 0
  return (
    <div className={cn('space-y-1', className)}>
      <div className="relative h-12 cursor-pointer touch-none overflow-hidden bg-white/[0.04]" {...(scrub ?? own)} title="Click to go there, drag to scrub">
        <MusicWave play={play} music={wave} secOf={secOf} view={view} hear={hear} />
        <div ref={head} className="pointer-events-none absolute inset-y-0 w-px bg-white" />
        {noFile && (
          <p className="absolute inset-0 flex items-center justify-center px-3 text-center text-[11px] text-text-tertiary">
            <Music className="mr-1.5 h-3.5 w-3.5 shrink-0" /> Add this cue&apos;s temp track (the Temp column of the cue sheet) to hear it on its own.
          </p>
        )}
      </div>
      <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', padX)}>
        <div role="radiogroup" aria-label="What you hear" className="inline-flex rounded-md border border-border p-0.5">
          {((noCut ? ['music', 'raw'] : ['cut', 'music', 'raw']) as Hear[]).map((h) => {
            const off = h !== 'cut' && !ready
            return (
              <button
                key={h}
                type="button"
                role="radio"
                aria-checked={hear === h}
                disabled={off}
                onClick={() => onHear(h)}
                title={h === 'cut' ? "The cut's own sound" : h === 'music' ? 'The music on its own, with its fades and volume as cut' : 'The music on its own, no fades or volume changes'}
                className={cn(
                  'rounded px-2 py-0.5 text-[11px] font-medium',
                  hear === h ? 'bg-accent-muted text-text-primary' : 'text-text-secondary hover:text-text-primary',
                  off && 'cursor-not-allowed opacity-40 hover:text-text-secondary',
                )}
              >
                {HEAR_LABEL[h]}
              </button>
            )
          })}
        </div>
        {slots.length > 1 && (
          <select
            value={slot ?? ''}
            onChange={(e) => setPicked(e.target.value as Slot)}
            aria-label="Which file plays"
            className="h-6 rounded border border-border bg-bg-tertiary px-1.5 text-[11px] text-text-primary"
          >
            <option value="temp">Temp</option>
            <option value="master">Master</option>
          </select>
        )}
        {slots.length === 1 && <span className="text-[11px] text-text-tertiary">{slot === 'temp' ? 'Temp' : 'Master'}</span>}
        <span className="min-w-0 flex-1 text-[11px]">
          {slot && !music && !error && (
            <span className="inline-flex items-center gap-1 text-text-tertiary">
              <Loader2 className="h-3 w-3 animate-spin" /> Loading the music…
            </span>
          )}
          {error && <span className="text-status-error">{error}</span>}
          {play && !play.placed && slot && (
            <span className="text-text-tertiary">This cut&apos;s AAF was imported before the music could be placed: import it again to hear it on its own.</span>
          )}
          {check && play?.placed && (
            <span className={cn('inline-flex items-start gap-1', check.ok ? 'text-emerald-300' : 'text-amber-300')}>
              {check.ok ? <Check className="mt-px h-3 w-3 shrink-0" /> : <AlertTriangle className="mt-px h-3 w-3 shrink-0" />}
              {check.lines.join(' ')}
            </span>
          )}
        </span>
        <span className="text-[10px] text-text-tertiary max-sm:hidden">M switches</span>
      </div>
    </div>
  )
}


/** Play or pause a cue's music on its own, from the cue sheet's row (fork). */
export function ListenButton({ clock, onStart, label }: { clock: Clock | null; onStart: () => void; label: string }) {
  const playing = React.useSyncExternalStore(
    (cb) => {
      if (!clock) return () => {}
      clock.addEventListener('play', cb)
      clock.addEventListener('pause', cb)
      return () => {
        clock.removeEventListener('play', cb)
        clock.removeEventListener('pause', cb)
      }
    },
    () => !!clock && !clock.paused,
    () => false,
  )
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onStart()
      }}
      title={playing ? 'Pause the music' : 'Hear the music as the cut plays it, without the picture'}
      aria-label={label}
      className={cn('rounded-full p-1.5 hover:bg-white/10', playing ? 'text-emerald-300' : 'text-text-tertiary hover:text-text-primary')}
    >
      {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
    </button>
  )
}

type WaveProps = {
  secOf: (rec: number) => number
  view: { from: number; length: number }
}

function MusicWave({ play, music, secOf, view, hear, compact }: WaveProps & {
  play?: CuePlay
  music: Pick<LoadedMusic, 'peaks'> | null
  hear: Hear
  compact?: boolean
}) {
  // ── the waveform ──
  const canvas = React.useRef<HTMLCanvasElement>(null)
  const [width, setWidth] = React.useState(0)
  React.useEffect(() => {
    const el = canvas.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  React.useEffect(() => {
    const el = canvas.current
    if (!el || !width) return
    const dpr = window.devicePixelRatio || 1
    const H = 48
    el.width = width * dpr
    el.height = H * dpr
    const g = el.getContext('2d')
    if (!g) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, width, H)
    if (!play || !(view.length > 0)) return
    const fps = play.fps || 24
    const secs = (x: number) => view.from + (x / width) * view.length
    const pieceAt = (t: number) => play.pieces.find((p) => secOf(p.in) <= t && t < secOf(p.out))
    // The loudest the cut sets it, so the levels read against each other.
    let top = 0
    for (const p of play.pieces) for (let f = 0; f <= p.out - p.in; f += 4) top = Math.max(top, levelAt(p, f, 'music'))
    top = top || 1
    const mid = H / 2
    // Each piece's stretch, so gaps read as gaps even before the file loads.
    g.fillStyle = 'rgba(52,211,153,0.08)'
    for (const p of play.pieces) {
      const x0 = ((secOf(p.in) - view.from) / view.length) * width
      const x1 = ((secOf(p.out) - view.from) / view.length) * width
      if (x1 > 0 && x0 < width) g.fillRect(Math.max(0, x0), 0, Math.min(width, x1) - Math.max(0, x0), H)
    }
    const env: [number, number][] = []
    for (let x = 0; x < width; x++) {
      const t = secs(x + 0.5)
      const p = pieceAt(t)
      if (!p) {
        env.push([x, NaN])
        continue
      }
      const f = (t - secOf(p.in)) * fps
      const lvl = levelAt(p, f, 'music') / top
      env.push([x, lvl])
      if (!music || p.sec === null) continue
      const s0 = p.sec + (t - secOf(p.in))
      const s1 = s0 + view.length / width
      let pk = 0
      for (let i = Math.floor(s0 * PEAKS_PER_SEC); i <= Math.floor(s1 * PEAKS_PER_SEC) && i < music.peaks.length; i++) pk = Math.max(pk, music.peaks[i] || 0)
      const raw = pk * (mid - 2)
      // The file as it is, faint; as the cut has it, bright.
      g.fillStyle = 'rgba(255,255,255,0.16)'
      g.fillRect(x, mid - raw, 1, raw * 2)
      const heard = raw * (hear === 'raw' ? 1 : lvl)
      g.fillStyle = 'rgba(52,211,153,0.9)'
      g.fillRect(x, mid - heard, 1, Math.max(0.5, heard * 2))
    }
    // The level as cut: fades and volume.
    g.strokeStyle = 'rgba(251,191,36,0.9)'
    g.lineWidth = 1
    g.beginPath()
    let on = false
    for (const [x, l] of env) {
      if (Number.isNaN(l)) {
        on = false
        continue
      }
      const y = H - 2 - l * (H - 4)
      if (on) g.lineTo(x + 0.5, y)
      else g.moveTo(x + 0.5, y)
      on = true
    }
    g.stroke()
  }, [width, play, music, view.from, view.length, hear, secOf])


  return <canvas ref={canvas} className={compact ? 'block h-full w-full' : 'block h-12 w-full'} aria-label="The cue's music, where the cut plays it" />
}

// One selected cue, with no audio transport of its own. Don't decode every
// file the editor passes over when holding an arrow key.
export function CueWaveform({ assetId, cueId, secOf, view }: WaveProps & {assetId:string; cueId:string}) {
  const [settled, setSettled] = React.useState(false)
  React.useEffect(() => {
    const timer = window.setTimeout(() => setSettled(true), 200)
    return () => window.clearTimeout(timer)
  }, [cueId])
  const { data: play, error: lookupError } = useCuePlay(assetId, settled ? cueId : null)
  const slot = play?.files?.temp ? 'temp' : play?.files?.master ? 'master' : null
  const { wave, error } = useMusic(assetId, play, play?.placed ? slot : null)
  if (!play?.placed || !wave) {
    const unavailable = lookupError || error || (play && (!play.placed || !slot))
    return <span className="flex h-full items-center justify-center text-[11px] text-text-tertiary">
      {unavailable ? 'No linked waveform' : 'Loading waveform…'}
    </span>
  }
  return <MusicWave play={play} music={wave} secOf={secOf} view={view} hear="music" compact />
}
