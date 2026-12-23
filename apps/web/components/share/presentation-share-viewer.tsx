'use client'

/**
 * Presentation and reel share pages (fork).
 *
 * A link whose appearance has `page_style: 'presentation'` or `'reel'` opens
 * this instead of the review screen: the work on a large stage, the project's
 * logo and the link's title above it, the other items in a strip below, and
 * nothing else on screen. It is how a finished cut goes to a client.
 *
 *   presentation  pick any item from the strip; one at a time
 *   reel          plays the videos (and audio) back to back from the first,
 *                 with each item's name shown briefly as it starts
 *
 * Viewers who may comment get a "Leave feedback" button that switches to the
 * ordinary review screen.
 */
import * as React from 'react'
import { ChevronLeft, ChevronRight, Download, FileText, Film, Image as ImageIcon, Loader2, Maximize, MessageSquare, Music, Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { cn, formatTime } from '@/lib/utils'
import { ProgressBar } from '@/components/review/progress-bar'
import { useShareAppearance } from '@/hooks/use-share-appearance'
import type { ShareBranding, ShareLinkAppearance, SharePermission } from '@/types'
import { guardHls } from '@/lib/frame-guard'
import { usesNativeHls } from '@/lib/playback-engine'
import { hlsStartConfig } from '@/lib/hls-bandwidth'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'

export interface PresentationItem {
  id: string
  name: string
  asset_type: string
  thumbnail_url?: string | null
}

interface StreamInfo {
  url: string
  asset_type: string
  pages?: string[] | null
}

interface Props {
  token: string
  shareSession?: string | null
  /** Set for a single-asset link; otherwise the link's items are fetched. */
  singleAsset?: PresentationItem | null
  title: string
  description?: string | null
  createdByName?: string | null
  permission: SharePermission
  allowDownload: boolean
  appearance: ShareLinkAppearance | null
  branding: ShareBranding | null
  onOpenReview?: () => void
}

function sessionParam(shareSession?: string | null, first = false): string {
  if (!shareSession) return ''
  return `${first ? '?' : '&'}share_session=${encodeURIComponent(shareSession)}`
}

/** Every asset in a folder/project link, depth first, in the link's order. */
async function collectItems(token: string, shareSession?: string | null): Promise<PresentationItem[]> {
  const out: PresentationItem[] = []
  async function walk(folderId: string | null, depth: number) {
    if (depth > 6) return
    const folder = folderId ? `folder_id=${folderId}&` : ''
    const res = await fetch(`${API_URL}/share/${token}/assets?${folder}page=1&per_page=500${sessionParam(shareSession)}`)
    if (!res.ok) return
    const data = (await res.json()) as { assets?: PresentationItem[]; subfolders?: { id: string }[] }
    out.push(...(data.assets ?? []))
    for (const sub of data.subfolders ?? []) await walk(sub.id, depth + 1)
  }
  await walk(null, 0)
  return out
}

function absolute(url: string): string {
  return url.startsWith('/') ? `${API_URL}${url}` : url
}

function TypeIcon({ type, className }: { type: string; className?: string }) {
  if (type === 'video') return <Film className={className} />
  if (type === 'audio') return <Music className={className} />
  if (type === 'document') return <FileText className={className} />
  return <ImageIcon className={className} />
}

function StageVideo({ src, audio, autoPlay, onEnded }: { src: string; audio?: boolean; autoPlay: boolean; onEnded?: () => void }) {
  const ref = React.useRef<HTMLVideoElement & HTMLAudioElement>(null)
  React.useEffect(() => {
    const media = ref.current
    if (!media || !src) return
    let destroy: (() => void) | undefined
    let cancelled = false
    const play = () => { if (autoPlay) media.play().catch(() => {}) }
    if (src.includes('.m3u8')) {
      // hls.js wherever it runs, as the review player does; the browser's own
      // HLS only where it doesn't (older iOS). Chrome now answers "maybe" to
      // canPlayType for HLS, and its native player stalls on these streams, so
      // asking canPlayType first left the reel and presentation pages black.
      // With the frame guard (fork, #386): a seek shows the frame asked for.
      import('hls.js').then(({ default: Hls }) => {
        if (cancelled) return
        if (Hls.isSupported() && !usesNativeHls(media, false)) {
          const hls = new Hls({ enableWorker: true, ...hlsStartConfig() })
          hls.loadSource(src)
          hls.attachMedia(media)
          const unguard = guardHls(media, hls, Hls.Events.FRAG_BUFFERED)
          hls.on(Hls.Events.MANIFEST_PARSED, play)
          destroy = () => {
            unguard()
            hls.destroy()
          }
        } else {
          media.src = src
          play()
        }
      })
    } else {
      media.src = src
      play()
    }
    return () => {
      cancelled = true
      destroy?.()
    }
  }, [src, autoPlay])

  // Space plays and pauses from anywhere on the page, handled here rather
  // than by the browser's controls: those take keyboard focus on a click
  // (the video, or the scrub bar inside it) and then draw a focus outline
  // around whatever Space was pressed on.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return
      if (t instanceof HTMLElement && t.isContentEditable) return
      // A focused button or link other than the media keeps its own Space.
      if (t instanceof HTMLElement && t !== ref.current && t.closest('button, a, [role="button"]')) return
      const media = ref.current
      if (!media) return
      e.preventDefault()
      if (media.paused) media.play().catch(() => {})
      else media.pause()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Our own controls, not the browser's: the browser's scrub bar takes
  // keyboard focus on a click and then draws a blue outline around itself as
  // soon as Space is pressed, and nothing outside it can clear that. The same
  // scrub bar as the review page, which doesn't.
  const [playing, setPlaying] = React.useState(false)
  const [time, setTime] = React.useState(0)
  const [duration, setDuration] = React.useState(0)
  const [buffered, setBuffered] = React.useState(0)
  const [muted, setMuted] = React.useState(false)
  React.useEffect(() => {
    const media = ref.current
    if (!media) return
    const sync = () => {
      setPlaying(!media.paused)
      setTime(media.currentTime)
      setDuration(Number.isFinite(media.duration) ? media.duration : 0)
      setMuted(media.muted)
      if (media.buffered.length > 0) setBuffered(media.buffered.end(media.buffered.length - 1))
    }
    const events = ['play', 'pause', 'timeupdate', 'durationchange', 'loadedmetadata', 'progress', 'volumechange', 'seeked']
    events.forEach((ev) => media.addEventListener(ev, sync))
    return () => events.forEach((ev) => media.removeEventListener(ev, sync))
  }, [src])

  const toggle = () => {
    const media = ref.current
    if (!media) return
    if (media.paused) media.play().catch(() => {})
    else media.pause()
  }
  const seek = (t: number) => {
    const media = ref.current
    if (media) media.currentTime = Math.max(0, Math.min(t, media.duration || t))
  }
  const fullscreen = () => {
    const box = ref.current?.parentElement
    if (!box) return
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    else box.requestFullscreen?.().catch(() => {})
  }
  // Clicking a control must not leave it focused (that is what draws the
  // outline); keyboard users still reach them with Tab.
  const noFocus = (e: React.MouseEvent) => e.preventDefault()
  const btn = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white/90 hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-1 focus-visible:ring-white/40'

  const controls = (
    <div className="flex items-center gap-2 px-2 py-1.5">
      <button type="button" onMouseDown={noFocus} onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} className={btn}>
        {playing ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
      </button>
      <div className="min-w-0 flex-1">
        <ProgressBar currentTime={time} duration={duration} buffered={buffered} streamUrl={audio ? null : src} onSeek={seek} />
      </div>
      <span className="shrink-0 font-mono text-[11px] tabular-nums text-white/70">
        {formatTime(time)} / {formatTime(duration)}
      </span>
      <button
        type="button"
        onMouseDown={noFocus}
        onClick={() => { const m = ref.current; if (m) m.muted = !m.muted }}
        aria-label={muted ? 'Unmute' : 'Mute'}
        className={btn}
      >
        {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
      </button>
      {!audio && (
        <button type="button" onMouseDown={noFocus} onClick={fullscreen} aria-label="Fullscreen" className={btn}>
          <Maximize className="h-4 w-4" />
        </button>
      )}
    </div>
  )

  if (audio) {
    return (
      <div className="w-full max-w-2xl rounded-lg bg-black/60">
        <audio ref={ref} onEnded={onEnded} className="hidden" />
        {controls}
      </div>
    )
  }
  // Sized to the stage, not to the video: before the first frame a video has
  // no size of its own, and max-* alone drew it as a small black box.
  return (
    <div className="group relative h-full w-full overflow-hidden rounded-lg bg-black shadow-2xl">
      <video
        ref={ref}
        playsInline
        onEnded={onEnded}
        onClick={toggle}
        className="h-full w-full cursor-pointer object-contain outline-none"
      />
      <div
        className={cn(
          'absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent pt-6 transition-opacity',
          playing ? 'opacity-0 group-hover:opacity-100 focus-within:opacity-100' : 'opacity-100',
        )}
      >
        {controls}
      </div>
    </div>
  )
}

export function PresentationShareViewer({
  token, shareSession, singleAsset, title, description, createdByName,
  permission, allowDownload, appearance, branding, onOpenReview,
}: Props) {
  const isReel = appearance?.page_style === 'reel'
  const accentColor = appearance?.accent_color ?? branding?.primary_color
  const isDark = appearance?.theme !== 'light'
  useShareAppearance(accentColor, isDark)

  const [items, setItems] = React.useState<PresentationItem[] | null>(singleAsset ? [singleAsset] : null)
  const [index, setIndex] = React.useState(0)
  // The loaded item, tagged with its id: anything else means still loading.
  const [loaded, setLoaded] = React.useState<{ id: string; stream?: StreamInfo; error?: string } | null>(null)
  // Browsers block sound until the viewer interacts, so a reel starts on a click.
  const [started, setStarted] = React.useState(!isReel)
  // The item whose title card has already faded; any other item shows one.
  const [titleDoneFor, setTitleDoneFor] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (singleAsset) return
    let cancelled = false
    collectItems(token, shareSession).then((all) => {
      if (cancelled) return
      // A reel is a run of playable media; a presentation shows everything.
      setItems(isReel ? all.filter((a) => a.asset_type === 'video' || a.asset_type === 'audio') : all)
    }).catch(() => { if (!cancelled) setItems([]) })
    return () => { cancelled = true }
  }, [token, shareSession, singleAsset, isReel])

  const current = items?.[index] ?? null

  React.useEffect(() => {
    if (!current) return
    let cancelled = false
    const id = current.id
    fetch(`${API_URL}/share/${token}/stream/${id}${sessionParam(shareSession, true)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('This item could not be loaded'))))
      .then((data: StreamInfo) => { if (!cancelled) setLoaded({ id, stream: data }) })
      .catch((e: Error) => { if (!cancelled) setLoaded({ id, error: e.message }) })
    return () => { cancelled = true }
  }, [current, token, shareSession])
  const ready = loaded && current && loaded.id === current.id ? loaded : null
  const stream = ready?.stream ?? null
  const error = ready?.error ?? null

  // Reel: show the item's name over the picture for a moment as it starts.
  const titleCard = isReel && started && !!current && titleDoneFor !== current.id
  React.useEffect(() => {
    if (!titleCard || !current) return
    const id = current.id
    const t = setTimeout(() => setTitleDoneFor(id), 2500)
    return () => clearTimeout(t)
  }, [titleCard, current])

  const count = items?.length ?? 0
  const go = React.useCallback((i: number) => {
    if (!count) return
    setIndex(Math.max(0, Math.min(count - 1, i)))
  }, [count])
  const next = () => { if (index < count - 1) go(index + 1) }

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (el && ['INPUT', 'TEXTAREA', 'SELECT', 'VIDEO', 'AUDIO'].includes(el.tagName)) return
      if (e.key === 'ArrowRight') go(index + 1)
      if (e.key === 'ArrowLeft') go(index - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, index])

  async function download() {
    if (!current) return
    const res = await fetch(`${API_URL}/share/${token}/stream/${current.id}?download=true${sessionParam(shareSession)}`)
    if (!res.ok) return
    const data = (await res.json()) as { url: string }
    window.location.href = absolute(data.url)
  }

  function renderStage() {
    if (!current) return null
    if (!ready) {
      return <Loader2 className="h-8 w-8 animate-spin text-text-tertiary" />
    }
    if (error || !stream) {
      return <p className="text-sm text-text-secondary">{error ?? 'Not available'}</p>
    }
    const src = absolute(stream.url)
    switch (current.asset_type) {
      case 'video':
        return <StageVideo key={current.id} src={src} autoPlay={started && (isReel || index > 0)} onEnded={isReel ? next : undefined} />
      case 'audio':
        return (
          <div className="flex w-full flex-col items-center gap-6">
            <Music className="h-16 w-16 text-text-tertiary" />
            <StageVideo key={current.id} src={src} audio autoPlay={started && isReel} onEnded={isReel ? next : undefined} />
          </div>
        )
      case 'document':
        return (
          <div className="h-full w-full overflow-y-auto">
            <div className="mx-auto flex max-w-3xl flex-col gap-4 py-2">
              {(stream.pages ?? []).map((p, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={p} src={p} alt={`${current.name}, page ${i + 1}`} loading="lazy" className="w-full rounded-md shadow-xl bg-white" />
              ))}
            </div>
          </div>
        )
      default:
        // eslint-disable-next-line @next/next/no-img-element
        return <img src={src} alt={current.name} className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" />
    }
  }

  const canComment = permission !== 'view'

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-bg-primary text-text-primary">
      {/* Header: brand, title, actions */}
      <header className="flex shrink-0 items-center gap-4 px-6 py-4 md:px-10">
        {branding?.logo_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={branding.logo_url} alt="" className="h-8 w-auto max-w-[160px] object-contain" />
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold md:text-xl">{title}</h1>
          {(description || createdByName) && (
            <p className="truncate text-sm text-text-secondary">
              {description}
              {description && createdByName ? ' · ' : ''}
              {createdByName ? `Shared by ${createdByName}` : ''}
            </p>
          )}
        </div>
        {allowDownload && current && (
          <button type="button" onClick={download} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:bg-bg-hover">
            <Download className="h-4 w-4" /> <span className="hidden sm:inline">Download</span>
          </button>
        )}
        {canComment && onOpenReview && (
          <button type="button" onClick={onOpenReview} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-medium text-text-inverse hover:bg-accent-hover">
            <MessageSquare className="h-4 w-4" /> <span className="hidden sm:inline">Leave feedback</span>
          </button>
        )}
      </header>

      {/* Stage */}
      <main className="relative flex min-h-0 flex-1 items-center justify-center px-4 pb-4 md:px-10">
        {items === null ? (
          <Loader2 className="h-8 w-8 animate-spin text-text-tertiary" />
        ) : count === 0 ? (
          <p className="text-sm text-text-secondary">{isReel ? 'There is nothing to play in this reel yet.' : 'Nothing has been shared here yet.'}</p>
        ) : !started ? (
          <button
            type="button"
            onClick={() => setStarted(true)}
            className="group relative flex aspect-video w-full max-w-4xl items-center justify-center overflow-hidden rounded-xl bg-black shadow-2xl"
          >
            {items[0]?.thumbnail_url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={items[0].thumbnail_url} alt="" className="absolute inset-0 h-full w-full object-cover opacity-60 transition-opacity group-hover:opacity-75" />
            )}
            <span className="relative flex flex-col items-center gap-3 text-white">
              <span className="flex h-16 w-16 items-center justify-center rounded-full bg-accent shadow-lg"><Play className="ml-1 h-7 w-7" /></span>
              <span className="text-sm font-medium">Play reel · {count} {count === 1 ? 'item' : 'items'}</span>
            </span>
          </button>
        ) : (
          <>
            <div className="flex h-full w-full items-center justify-center">{renderStage()}</div>
            {titleCard && current && (
              <div className="pointer-events-none absolute left-1/2 top-6 -translate-x-1/2 rounded-full bg-black/70 px-4 py-1.5 text-sm text-white">
                {current.name}
              </div>
            )}
            {count > 1 && (
              <>
                <button type="button" aria-label="Previous" onClick={() => go(index - 1)} disabled={index === 0}
                  className="absolute left-2 top-1/2 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-bg-elevated/80 text-text-secondary hover:text-text-primary disabled:opacity-0 md:flex">
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <button type="button" aria-label="Next" onClick={() => go(index + 1)} disabled={index === count - 1}
                  className="absolute right-2 top-1/2 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-bg-elevated/80 text-text-secondary hover:text-text-primary disabled:opacity-0 md:flex">
                  <ChevronRight className="h-5 w-5" />
                </button>
              </>
            )}
          </>
        )}
      </main>

      {/* Caption + strip */}
      {current && count > 0 && (
        <footer className="shrink-0 border-t border-border px-4 py-3 md:px-10">
          <div className="mb-2 flex items-center gap-2 text-sm">
            <span className="truncate font-medium">{current.name}</span>
            {count > 1 && <span className="shrink-0 text-text-tertiary tabular-nums">{index + 1} / {count}</span>}
            {isReel && index < count - 1 && (
              <span className="ml-auto hidden truncate text-text-tertiary sm:inline">Up next: {items![index + 1].name}</span>
            )}
          </div>
          {count > 1 && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {items!.map((it, i) => (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => { setStarted(true); go(i) }}
                  title={it.name}
                  className={cn(
                    'relative h-16 w-28 shrink-0 overflow-hidden rounded-md border-2 bg-bg-tertiary transition-colors',
                    i === index ? 'border-accent' : 'border-transparent opacity-70 hover:opacity-100',
                  )}
                >
                  {it.thumbnail_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={it.thumbnail_url} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-text-tertiary"><TypeIcon type={it.asset_type} className="h-5 w-5" /></span>
                  )}
                </button>
              ))}
            </div>
          )}
          {branding?.custom_footer && <p className="mt-2 text-center text-xs text-text-tertiary">{branding.custom_footer}</p>}
        </footer>
      )}
    </div>
  )
}
