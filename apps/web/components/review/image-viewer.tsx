'use client'

import * as React from 'react'
import Image from 'next/image'
import {
  TransformWrapper,
  TransformComponent,
  useControls,
} from 'react-zoom-pan-pinch'
import {
  ZoomIn,
  ZoomOut,
  Maximize2,
  Scan,
  ChevronLeft,
  ChevronRight,
  Loader2,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { CLEAR_CORNER, CLEAR_CORNER_VALUE } from '@/lib/dock-state'
import { useRemembered } from '@/lib/use-remembered'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useReviewStore } from '@/stores/review-store'
import { useReview } from '@/components/review/review-provider'
import { ImageFrameConstraint } from '@/components/review/image-frame-constraint'
import type { Asset, AssetVersion, MediaFile } from '@/types'

// ─── Types ────────────────────────────────────────────────────────────────────

interface StreamResponse {
  url: string
  /** Documents: one image link per rendered page. */
  pages?: string[] | null
}

// AssetVersion already has files?: MediaFile[]
type VersionWithFiles = AssetVersion

// ─── Zoom Controls ────────────────────────────────────────────────────────────

function ZoomControls() {
  const { zoomIn, zoomOut, resetTransform, centerView } = useControls()

  return (
    <div className="absolute bottom-4 z-10 flex flex-col gap-1" style={{ right: CLEAR_CORNER_VALUE }}>
      <button
        onClick={() => zoomIn()}
        className="flex h-8 w-8 items-center justify-center rounded bg-bg-elevated/90 text-text-secondary backdrop-blur-sm transition-colors hover:bg-bg-hover hover:text-text-primary border border-border"
        title="Zoom in"
      >
        <ZoomIn className="h-4 w-4" />
      </button>
      <button
        onClick={() => zoomOut()}
        className="flex h-8 w-8 items-center justify-center rounded bg-bg-elevated/90 text-text-secondary backdrop-blur-sm transition-colors hover:bg-bg-hover hover:text-text-primary border border-border"
        title="Zoom out"
      >
        <ZoomOut className="h-4 w-4" />
      </button>
      <button
        onClick={() => centerView(1)}
        className="flex h-8 w-8 items-center justify-center rounded bg-bg-elevated/90 text-text-secondary backdrop-blur-sm transition-colors hover:bg-bg-hover hover:text-text-primary border border-border"
        title="Actual size"
      >
        <Scan className="h-4 w-4" />
      </button>
      <button
        onClick={() => resetTransform()}
        className="flex h-8 w-8 items-center justify-center rounded bg-bg-elevated/90 text-text-secondary backdrop-blur-sm transition-colors hover:bg-bg-hover hover:text-text-primary border border-border"
        title="Fit to screen"
      >
        <Maximize2 className="h-4 w-4" />
      </button>
    </div>
  )
}

// ─── Single Image View ─────────────────────────────────────────────────────────

interface SingleImageProps {
  url: string
  alt: string
  containerRef: React.RefObject<HTMLDivElement | null>
  onImageLoad: (width: number, height: number) => void
}

function SingleImage({ url, alt, containerRef, onImageLoad, annotationOverlay, isDrawingMode }: SingleImageProps & { annotationOverlay?: React.ReactNode; isDrawingMode?: boolean }) {
  const imgRef = React.useRef<HTMLImageElement>(null)

  const handleLoad = () => {
    const img = imgRef.current
    if (img) {
      onImageLoad(img.naturalWidth, img.naturalHeight)
    }
  }

  return (
    <div ref={containerRef} className="relative flex items-center justify-center w-full h-full">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={imgRef}
        src={url}
        alt={alt}
        onLoad={handleLoad}
        className="max-w-full max-h-full object-contain select-none"
        draggable={false}
      />
      {/* Annotation overlay — pinned to the picture itself (not the letterboxed
          container box), so coordinates stay image-relative across containers of
          different aspect ratio. Moves with zoom/pan by sitting in the transform. */}
      {annotationOverlay && (
        <ImageFrameConstraint
          imgRef={imgRef}
          className={isDrawingMode ? 'pointer-events-auto' : 'pointer-events-none'}
        >
          {annotationOverlay}
        </ImageFrameConstraint>
      )}
    </div>
  )
}

// ─── Skeleton ─────────────────────────────────────────────────────────────────

function ImageSkeleton() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-bg-secondary">
      <div className="flex flex-col items-center gap-3">
        <Loader2 className="h-8 w-8 animate-spin text-text-tertiary" />
        <p className="text-sm text-text-tertiary">Loading image…</p>
      </div>
    </div>
  )
}

// ─── Main Component ────────────────────────────────────────────────────────────

interface ImageViewerProps {
  asset: Asset
  version: VersionWithFiles | null
  className?: string
  /** Optional: rendered on top of the image for annotations */
  annotationCanvas?: React.ReactNode
}

export function ImageViewer({ asset, version, className, annotationCanvas }: ImageViewerProps) {
  const { isDrawingMode, setFocusedCommentId, setActiveAnnotation } = useReviewStore()
  const activeAnnotation = useReviewStore((s) => s.activeAnnotation)
  // Documents read as one long scroll (fork), remembered per browser; a page
  // at a time while drawing or showing a drawing, which sits on one page.
  const [scrollPref, setScrollPref] = useRemembered('ff-doc-scroll', true)
  const setPlayheadTime = useReviewStore((s) => s.setPlayheadTime)
  const seekTarget = useReviewStore((s) => s.seekTarget)

  const handleImageClick = () => {
    if (!isDrawingMode) {
      setFocusedCommentId(null)
      setActiveAnnotation(null)
    }
  }

  // For carousel: track current position
  const [carouselIndex, setCarouselIndex] = React.useState(0)

  // Presigned stream URLs indexed by media_file id (or 'single')
  const [imageUrls, setImageUrls] = React.useState<Record<string, string>>({})
  const [isLoading, setIsLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)

  // Displayed image natural dimensions (used to size the annotation canvas)
  const [imageDimensions, setImageDimensions] = React.useState<{ w: number; h: number } | null>(
    null,
  )

  const containerRef = React.useRef<HTMLDivElement>(null)

  // Sorted carousel media files
  const mediaFiles = React.useMemo<MediaFile[]>(() => {
    if (!version?.files) return []
    return [...version.files].sort((a, b) => (a.sequence_order ?? 0) - (b.sequence_order ?? 0))
  }, [version])

  const isCarousel = asset.asset_type === 'image_carousel'
  // A document is paged like a carousel, from the page images the API links.
  // The review store's playhead holds the 1-based page number, so a comment's
  // "timecode" is the page it was left on and clicking it turns to that page.
  const isDocument = asset.asset_type === 'document'
  const [pageUrls, setPageUrls] = React.useState<string[]>([])
  const totalImages = isDocument ? pageUrls.length : isCarousel ? mediaFiles.length : 1

  // Access share context for share-mode stream fetching
  let shareToken: string | undefined
  let shareSession: string | null | undefined
  try {
    const review = useReview()
    shareToken = review.shareToken
    shareSession = review.shareSession
  } catch {
    // Not inside ReviewProvider — normal mode
  }

  // Fetch stream URL(s)
  React.useEffect(() => {
    if (!version) return

    // In share mode, fetch via share endpoint
    if (shareToken) {
      let cancelled = false
      setIsLoading(true)
      setError(null)
      const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'
      const sp = shareSession ? `&share_session=${encodeURIComponent(shareSession)}` : ''
      fetch(`${API_URL}/share/${shareToken}/stream/${asset.id}?version_id=${version.id}${sp}`)
        .then(res => res.ok ? res.json() : Promise.reject(new Error('Failed to load image')))
        .then(data => {
          if (cancelled) return
          setImageUrls({ single: data.url })
          setPageUrls(Array.isArray(data.pages) ? data.pages : [])
        })
        .catch(err => { if (!cancelled) setError(err.message) })
        .finally(() => { if (!cancelled) setIsLoading(false) })
      return () => { cancelled = true }
    }

    let cancelled = false

    const fetchUrls = async () => {
      setIsLoading(true)
      setError(null)

      try {
        if (isCarousel) {
          const entries = await Promise.all(
            mediaFiles.map(async (mf) => {
              const data = await api.get<StreamResponse>(
                `/assets/${asset.id}/stream?media_file_id=${mf.id}&version_id=${version.id}`,
              )
              return [mf.id, data.url] as [string, string]
            }),
          )
          if (!cancelled) {
            setImageUrls(Object.fromEntries(entries))
          }
        } else {
          const data = await api.get<StreamResponse>(`/assets/${asset.id}/stream?version_id=${version.id}`)
          if (!cancelled) {
            setImageUrls({ single: data.url })
            setPageUrls(Array.isArray(data.pages) ? data.pages : [])
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load image')
        }
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }

    fetchUrls()
    return () => {
      cancelled = true
    }
  }, [asset.id, shareToken, shareSession, version, isCarousel, mediaFiles])

  // Reset carousel index when version changes
  React.useEffect(() => {
    setCarouselIndex(0)
  }, [version?.id])

  // Documents: publish the page as the playhead, and turn to the page a
  // comment (or anything else) seeks to.
  React.useEffect(() => {
    if (isDocument) setPlayheadTime(carouselIndex + 1)
  }, [isDocument, carouselIndex, setPlayheadTime])

  React.useEffect(() => {
    if (!isDocument || !seekTarget || pageUrls.length === 0) return
    const page = Math.round(seekTarget.time)
    setCarouselIndex(Math.min(pageUrls.length - 1, Math.max(0, page - 1)))
  }, [isDocument, seekTarget, pageUrls.length])

  const scrolling = isDocument && scrollPref && !isDrawingMode && !activeAnnotation
  // Where the scroll is: the page most in view becomes the page (comments
  // are left on it); a page asked for from outside scrolls into view.
  const scrollBox = React.useRef<HTMLDivElement>(null)
  const fromScroll = React.useRef(false)
  React.useEffect(() => {
    if (!scrolling) return
    if (fromScroll.current) {
      fromScroll.current = false
      return
    }
    scrollBox.current?.querySelector(`[data-doc-page="${carouselIndex}"]`)?.scrollIntoView({ block: 'start' })
  }, [scrolling, carouselIndex])
  React.useEffect(() => {
    const box = scrollBox.current
    if (!scrolling || !box || typeof IntersectionObserver === 'undefined') return
    const seen = new Map<number, number>()
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(Number((e.target as HTMLElement).dataset.docPage), e.intersectionRatio)
        let best = -1
        let top = 0
        seen.forEach((r, i) => {
          if (r > top) {
            top = r
            best = i
          }
        })
        if (best >= 0) {
          setCarouselIndex((cur) => {
            if (cur !== best) fromScroll.current = true
            return best
          })
        }
      },
      { root: box, threshold: [0, 0.25, 0.5, 0.75, 1] },
    )
    box.querySelectorAll('[data-doc-page]').forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [scrolling, pageUrls.length])
  const [docZoom, setDocZoom] = React.useState(1)

  // Arrow keys / Page Up-Down turn pages, unless someone is typing.
  React.useEffect(() => {
    if (!isDocument) return
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        setCarouselIndex((i) => Math.min(pageUrls.length - 1, i + 1))
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        setCarouselIndex((i) => Math.max(0, i - 1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isDocument, pageUrls.length])

  // Current URL to display
  const currentUrl = React.useMemo(() => {
    if (isDocument) return pageUrls[carouselIndex]
    if (isCarousel) {
      const file = mediaFiles[carouselIndex]
      return file ? imageUrls[file.id] : undefined
    }
    return imageUrls['single']
  }, [isDocument, pageUrls, isCarousel, mediaFiles, carouselIndex, imageUrls])

  const handlePrev = () => setCarouselIndex((i) => Math.max(0, i - 1))
  const handleNext = () => setCarouselIndex((i) => Math.min(totalImages - 1, i + 1))

  const handleImageLoad = (w: number, h: number) => {
    setImageDimensions({ w, h })
  }

  if (isLoading) {
    return <ImageSkeleton />
  }

  if (error) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-bg-secondary">
        <p className="text-sm text-status-error">{error}</p>
      </div>
    )
  }

  if (!currentUrl) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-bg-secondary">
        <p className="text-sm text-text-tertiary">{isDocument ? 'No pages to show yet' : 'No image available'}</p>
      </div>
    )
  }

  return (
    <div className={cn('relative flex h-full w-full flex-col overflow-hidden bg-bg-primary', className)}>
      {scrolling ? (
        <div ref={scrollBox} className="relative flex-1 overflow-y-auto bg-bg-tertiary/40" onClick={handleImageClick}>
          <div className="flex flex-col items-center gap-4 px-4 py-4">
            {pageUrls.map((u, i) => (
              <div
                key={u}
                data-doc-page={i}
                className="relative w-full bg-white shadow-lg"
                style={{ maxWidth: `${Math.round(900 * docZoom)}px`, aspectRatio: '8.5 / 11' }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={u}
                  alt={`${asset.name} page ${i + 1}`}
                  loading="lazy"
                  // Its own shape once loaded (landscape pages, odd sizes).
                  onLoad={(e) => {
                    const im = e.currentTarget
                    if (im.naturalWidth && im.parentElement) im.parentElement.style.aspectRatio = `${im.naturalWidth} / ${im.naturalHeight}`
                  }}
                  className="block h-full w-full object-contain"
                />
                <span className="absolute bottom-1 right-2 rounded bg-black/50 px-1.5 text-[10px] text-white/80">{i + 1}</span>
              </div>
            ))}
          </div>
          <div className="pointer-events-none sticky bottom-3 flex justify-end pr-3">
            <div className="pointer-events-auto flex items-center gap-1 rounded-lg border border-border bg-bg-elevated/95 p-1 shadow-lg">
              <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={(e) => { e.stopPropagation(); setDocZoom((z) => Math.max(0.5, z - 0.25)) }} aria-label="Smaller">−</Button>
              <span className="w-10 text-center text-xs tabular-nums text-text-secondary">{Math.round(docZoom * 100)}%</span>
              <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={(e) => { e.stopPropagation(); setDocZoom((z) => Math.min(3, z + 0.25)) }} aria-label="Larger">+</Button>
            </div>
          </div>
        </div>
      ) : (
      <div className="relative flex-1 overflow-hidden" onClick={handleImageClick}>
        <TransformWrapper
          key={currentUrl}
          initialScale={1}
          minScale={0.1}
          maxScale={10}
          centerOnInit
          wheel={{ step: 0.08 }}
          pinch={{ step: 5 }}
          disabled={isDrawingMode}
        >
          {() => (
            <>
              <TransformComponent
                wrapperStyle={{ width: '100%', height: '100%' }}
                contentStyle={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <SingleImage
                  url={currentUrl}
                  alt={asset.name}
                  containerRef={containerRef}
                  onImageLoad={handleImageLoad}
                  annotationOverlay={annotationCanvas}
                  isDrawingMode={isDrawingMode}
                />
              </TransformComponent>

              <ZoomControls />
            </>
          )}
        </TransformWrapper>
      </div>
      )}

      {/* Carousel navigation */}
      {(isCarousel || isDocument) && totalImages > 1 && (
        <div className="flex shrink-0 items-center justify-center gap-3 border-t border-border bg-bg-secondary px-4 py-2" style={CLEAR_CORNER}>
          <Button
            variant="ghost"
            size="sm"
            onClick={handlePrev}
            disabled={carouselIndex === 0}
            className="h-7 w-7 p-0"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>

          <span className="text-sm text-text-secondary tabular-nums">
            {isDocument ? 'Page ' : ''}{carouselIndex + 1} / {totalImages}
          </span>
          {isDocument && (
            <button
              type="button"
              onClick={() => setScrollPref(!scrollPref)}
              title={scrollPref ? 'Show one page at a time' : 'Show all pages in one scroll'}
              className="rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary"
            >
              {scrollPref ? 'One page' : 'Scroll'}
            </button>
          )}

          <Button
            variant="ghost"
            size="sm"
            onClick={handleNext}
            disabled={carouselIndex === totalImages - 1}
            className="h-7 w-7 p-0"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>

          {/* Dot indicators: only while they still fit */}
          {totalImages <= 20 && <div className="flex gap-1">
            {Array.from({ length: totalImages }).map((_, i) => (
              <button
                key={i}
                onClick={() => setCarouselIndex(i)}
                className={cn(
                  'h-1.5 w-1.5 rounded-full transition-colors',
                  i === carouselIndex ? 'bg-accent' : 'bg-bg-hover hover:bg-text-tertiary',
                )}
              />
            ))}
          </div>}
        </div>
      )}
    </div>
  )
}
