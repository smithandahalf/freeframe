'use client'

/**
 * Quick look (fork, after macOS Finder): Space on a selected file in a
 * project folder opens a preview over the grid: videos play, images and
 * PDFs show, audio plays. ←/→ (or ↑/↓) move through the folder's files,
 * Enter opens the full viewer, Space or Esc closes.
 */
import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import useSWR from 'swr'
import { ChevronLeft, ChevronRight, ExternalLink, FileText, Loader2, Maximize, Pause, Play, Volume2, VolumeX, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { useQuickLookPref, useQuickLookSource } from '@/lib/quick-look-quality'
import { QualityPicker } from '@/components/editorial/quality-picker'
import { HoverFrame } from '@/components/editorial/hover-frame'
import type { AssetResponse } from '@/types'
import { cn } from '@/lib/utils'
import { zoomStyle, type ZoomOrigin } from '@/lib/zoom-origin'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'

type Stream = { url: string; asset_type: string; pages?: string[] | null }

export function QuickLook({
  assets,
  startId,
  onClose,
  onOpen,
  origin = null,
}: {
  assets: AssetResponse[]
  startId: string
  origin?: ZoomOrigin
  onClose: () => void
  onOpen: (asset: AssetResponse) => void
}) {
  const [index, setIndex] = React.useState(() => Math.max(0, assets.findIndex((a) => a.id === startId)))
  const asset = assets[index]
  const prev = index > 0 ? () => setIndex(index - 1) : undefined
  const next = index < assets.length - 1 ? () => setIndex(index + 1) : undefined

  const onKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement
    if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return
    if (e.key === ' ' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      onClose()
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowUp') && prev) {
      e.preventDefault()
      prev()
    } else if ((e.key === 'ArrowRight' || e.key === 'ArrowDown') && next) {
      e.preventDefault()
      next()
    } else if (e.key === 'Enter' && asset) {
      e.preventDefault()
      onOpen(asset)
    }
  }

  if (!asset) return null
  const btn = 'inline-flex h-9 w-9 items-center justify-center rounded-lg text-text-secondary hover:bg-white/10 hover:text-text-primary disabled:opacity-30'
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
          style={zoomStyle(origin)}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[min(1100px,94vw)] -translate-x-1/2 -translate-y-1/2 animate-zoom-open flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#141418] shadow-2xl outline-none"
        >
          <div className="flex items-center gap-2 px-3 py-2">
            <button type="button" className={btn} onClick={prev} disabled={!prev} title="Previous (←)" aria-label="Previous">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button type="button" className={btn} onClick={next} disabled={!next} title="Next (→)" aria-label="Next">
              <ChevronRight className="h-4 w-4" />
            </button>
            <Dialog.Title className="min-w-0 flex-1 truncate text-center text-sm text-text-primary">
              {asset.name}
              <span className="ml-2 text-xs text-text-tertiary">
                {index + 1} / {assets.length}
              </span>
            </Dialog.Title>
            <button type="button" className={btn} onClick={() => onOpen(asset)} title="Open (Enter)" aria-label="Open">
              <ExternalLink className="h-4 w-4" />
            </button>
            <Dialog.Close className={btn} aria-label="Close" title="Close (Space)">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <Body key={asset.id} asset={asset} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Body({ asset }: { asset: AssetResponse }) {
  const status = asset.latest_version?.processing_status
  const viewable = ['video', 'image', 'image_carousel', 'audio', 'document'].includes(asset.asset_type)
  const ready = !status || status === 'ready'
  const key = viewable && ready ? `/assets/${asset.id}/stream` : null
  const { data, error } = useSWR<Stream>(key, (k: string) => api.get<Stream>(k), { revalidateOnFocus: false })
  const url = data?.url ? (data.url.startsWith('/') ? `${API_URL}${data.url}` : data.url) : null

  if (!viewable || !ready || error) {
    return (
      <Placeholder asset={asset}>
        {!viewable
          ? 'No preview for this kind of file.'
          : !ready
            ? 'Still processing.'
            : error instanceof ApiError
              ? error.detail
              : "Couldn't load a preview."}
      </Placeholder>
    )
  }
  if (!url) {
    return (
      <div className="flex aspect-video items-center justify-center bg-black">
        <Loader2 className="h-6 w-6 animate-spin text-white/60" />
      </div>
    )
  }
  if (asset.asset_type === 'video') return <VideoBody src={url} />
  if (asset.asset_type === 'audio') {
    return (
      <div className="flex flex-col items-center gap-4 bg-black px-6 py-10">
        {asset.thumbnail_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={asset.thumbnail_url} alt="" className="max-h-[40vh] rounded-lg object-contain" />
        )}
        <audio src={url} controls autoPlay className="w-full max-w-xl" />
      </div>
    )
  }
  if (asset.asset_type === 'document') {
    const pages = data?.pages?.length ? data.pages : null
    if (!pages) return <iframe title={asset.name} src={url} className="h-[80vh] w-full bg-white" />
    return (
      <div className="min-h-0 flex-1 overflow-y-auto bg-neutral-900 p-4">
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          {pages.map((p, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={i} src={p} alt={`Page ${i + 1}`} className="w-full rounded shadow-lg" loading="lazy" />
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center bg-black">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt={asset.name} className="max-h-[82vh] max-w-full object-contain" />
    </div>
  )
}

function VideoBody({ src: master }: { src: string }) {
  // One rung for the whole quick look, the best unless picked otherwise (fork).
  const [qualityPref, setQualityPref] = useQuickLookPref()
  const { src, variants } = useQuickLookSource(master, qualityPref)
  const player = useVideoPlayer(src, { detached: true, steady: true })
  const { videoRef } = player
  // Starts playing as soon as it can (muted only if the browser insists).
  React.useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const go = () => {
      void v.play().catch(() => {
        v.muted = true
        void v.play().catch(() => {})
      })
    }
    if (v.readyState >= 2) go()
    else v.addEventListener('canplay', go, { once: true })
    return () => v.removeEventListener('canplay', go)
  }, [videoRef, src])
  // Our own bar (fork): hover shows the frame there, press and drag scrubs.
  const [now, setNow] = React.useState(0)
  const [dur, setDur] = React.useState(0)
  const [paused, setPaused] = React.useState(true)
  const [muted, setMuted] = React.useState(false)
  const [hover, setHover] = React.useState<{ t: number; pct: number } | null>(null)
  const scrubbing = React.useRef(false)
  const box = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const tick = () => setNow(v.currentTime)
    const meta = () => setDur(Number.isFinite(v.duration) ? v.duration : 0)
    const play = () => setPaused(false)
    const pause = () => setPaused(true)
    const vol = () => setMuted(v.muted)
    v.addEventListener('timeupdate', tick)
    v.addEventListener('seeked', tick)
    v.addEventListener('loadedmetadata', meta)
    v.addEventListener('durationchange', meta)
    v.addEventListener('play', play)
    v.addEventListener('pause', pause)
    v.addEventListener('volumechange', vol)
    return () => {
      v.removeEventListener('timeupdate', tick)
      v.removeEventListener('seeked', tick)
      v.removeEventListener('loadedmetadata', meta)
      v.removeEventListener('durationchange', meta)
      v.removeEventListener('play', play)
      v.removeEventListener('pause', pause)
      v.removeEventListener('volumechange', vol)
    }
  }, [videoRef, src])
  const toggle = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) void v.play().catch(() => {})
    else v.pause()
  }
  const at = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
    return { p, t: p * dur }
  }
  const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`
  const btn = 'inline-flex h-8 w-8 items-center justify-center rounded-md text-white/80 hover:bg-white/10 hover:text-white'
  return (
    <div ref={box} className="relative bg-black">
      <video ref={videoRef} playsInline onClick={toggle} className="max-h-[78vh] w-full cursor-pointer" />
      {player.isLoading && <Loader2 className="pointer-events-none absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 animate-spin text-white/60" />}
      <div
        className="relative h-1.5 cursor-pointer touch-none bg-white/15 before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
        onPointerMove={(e) => {
          const { p, t } = at(e)
          setHover(scrubbing.current ? null : { t, pct: p * 100 })
          if (scrubbing.current && e.buttons && videoRef.current) videoRef.current.currentTime = t
        }}
        onPointerLeave={() => setHover(null)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          scrubbing.current = true
          setHover(null)
          const { t } = at(e)
          if (videoRef.current) videoRef.current.currentTime = t
        }}
        onPointerUp={() => {
          scrubbing.current = false
        }}
        onPointerCancel={() => {
          scrubbing.current = false
        }}
      >
        <HoverFrame src={src} time={hover?.t ?? null} pct={hover?.pct ?? 0} />
        <div className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${dur ? (now / dur) * 100 : 0}%` }} />
      </div>
      <div className="flex items-center gap-1 px-2 py-1">
        <button type="button" className={btn} onClick={toggle} aria-label={paused ? 'Play' : 'Pause'}>
          {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
        </button>
        <span className="font-mono text-xs text-white/70">{clock(now)} / {clock(dur)}</span>
        <span className="flex-1" />
        <button type="button" className={btn} aria-label={muted ? 'Unmute' : 'Mute'} onClick={() => videoRef.current && (videoRef.current.muted = !videoRef.current.muted)}>
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </button>
        {variants.length > 1 && <QualityPicker pref={qualityPref} variants={variants} onPick={setQualityPref} />}
        <button type="button" className={btn} aria-label="Full screen" onClick={() => void box.current?.requestFullscreen?.().catch(() => {})}>
          <Maximize className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

function Placeholder({ asset, children }: { asset: AssetResponse; children: React.ReactNode }) {
  return (
    <div className="flex aspect-video flex-col items-center justify-center gap-3 bg-black text-sm text-text-tertiary">
      {asset.thumbnail_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={asset.thumbnail_url} alt="" className={cn('max-h-[50vh] max-w-[80%] rounded-lg object-contain')} />
      ) : (
        <FileText className="h-10 w-10" />
      )}
      <span>{children}</span>
    </div>
  )
}
