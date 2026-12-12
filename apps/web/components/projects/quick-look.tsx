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
import { ChevronLeft, ChevronRight, ExternalLink, FileText, Loader2, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { useVideoPlayer } from '@/hooks/use-video-player'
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

function VideoBody({ src }: { src: string }) {
  const player = useVideoPlayer(src, { detached: true })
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
  return (
    <div className="relative bg-black">
      <video ref={videoRef} playsInline controls className="max-h-[82vh] w-full" />
      {player.isLoading && <Loader2 className="pointer-events-none absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 animate-spin text-white/60" />}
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
