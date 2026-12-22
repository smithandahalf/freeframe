'use client'

import Hls, { type Level } from 'hls.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useReviewStore } from '@/stores/review-store'
import { hlsStartConfig, isWebKitOnly, saveBandwidth, steadyLevel } from '@/lib/hls-bandwidth'
import { frameClock } from '@/lib/frame-time'
import { attachFrameGuard, type FrameGuardStats } from '@/lib/frame-guard'
import { type MasterVariant, lastNativeHeight, noteNativeHeight, openingMaster, parseMaster, playlistDataUrl, qualityLabel, variantForPicture } from '@/lib/hls-master'
import { playbackEngine, usesNativeHls } from '@/lib/playback-engine'
import { watchPlayback } from '@/lib/playback-diagnostics'
import { displayedTime, timeMatchesPicture, trackDisplayedFrame } from '@/lib/displayed-frame'
import { cancelPause, isPausing, pausePicture, playPicture, setPictureRate } from '@/lib/pause-picture'
import { canFollowFrames, cancelFrame, requestFrame } from '@/lib/video-frames'

// ─── Types ────────────────────────────────────────────────────────────────────

export interface QualityLevel {
  index: number
  height: number
  bitrate: number
  label: string
}

export interface VideoPlayerControls {
  play: () => void
  pause: () => void
  togglePlay: () => void
  seek: (time: number) => void
  setPlaybackRate: (rate: number) => void
  setQuality: (levelIndex: number) => void
  setVolume: (volume: number) => void
  toggleMute: () => void
  toggleFullscreen: (containerEl: HTMLElement) => void
}

export interface VideoPlayerState {
  isPlaying: boolean
  currentTime: number
  duration: number
  buffered: number
  volume: number
  isMuted: boolean
  playbackRate: number
  qualityLevels: QualityLevel[]
  currentQuality: number
  selectedQuality: number
  isLoading: boolean
  isFullscreen: boolean
  error: string | null
}

export interface UseVideoPlayerReturn extends VideoPlayerControls, VideoPlayerState {
  videoRef: React.RefObject<HTMLVideoElement | null>
  hlsRef: React.RefObject<Hls | null>
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

/**
 * The frame guard's checks, newest last (fork, #386): for diagnostics and the
 * frame-accuracy tests (`window.__ffFrameChecks`). Kept short.
 */
function noteFrameCheck(r: { target: number; presented: number; wrong: boolean; corrected: boolean; gaveUp: boolean }) {
  const w = window as unknown as { __ffFrameChecks?: typeof r[] }
  const list = (w.__ffFrameChecks ??= [])
  list.push(r)
  if (list.length > 200) list.splice(0, list.length - 200)
}

export interface UseVideoPlayerOptions {
  /** Compare panes: don't touch global review-store signals (seekTarget/playheadTime/activeAnnotation). */
  detached?: boolean
  /** One quality for the whole play in Safari's engine (fork): a quick
   *  look. Switching rendition mid-play there flashes green frames. */
  steady?: boolean
  /** Where to open (fork: the universal playhead), in seconds. hls.js seeks
   *  to its own start once the stream's loaded, so a seek made sooner is
   *  undone; this is its start. Asked when the stream's set up. */
  startAt?: () => number | null
  /** The version's own frame rate (fork): with it, a pause settles on the
   *  frame on screen (lib/displayed-frame). Without it, on the element's time. */
  fps?: number | null
}

export function useVideoPlayer(
  src: string | null,
  options?: UseVideoPlayerOptions,
): UseVideoPlayerReturn {
  const detached = options?.detached === true
  const steady = options?.steady === true
  const startAtRef = useRef<(() => number | null) | null>(null)
  const fpsRef = useRef<number | null>(null)
  useEffect(() => {
    startAtRef.current = options?.startAt ?? null
    fpsRef.current = options?.fps && options.fps > 0 ? options.fps : null
    setPictureRate(videoRef.current, fpsRef.current)
  })
  const videoRef = useRef<HTMLVideoElement>(null)
  const hlsRef = useRef<Hls | null>(null)
  const syncIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // The armed `canplay` retry of a rejected play() (see togglePlay), together
  // with the element it was armed on. The <video> is reused across source and
  // version changes and an already-paused element fires no `pause` event, so
  // nothing but an explicit disarm stops a stale retry from starting playback
  // the user did not ask for.
  const playRetryRef = useRef<{ video: HTMLVideoElement; onCanPlay: () => void } | null>(null)
  // Bumped whenever the intent to play ends. A play() that is still pending
  // when the user pauses rejects (AbortError) only AFTER that pause, and must
  // not arm a retry from its own rejection.
  const playIntentRef = useRef(0)
  // Safari's own HLS (fork, #386): the master playlist (Auto), its renditions
  // for the quality menu, and the playlist the element is playing now.
  const nativeRef = useRef<{ master: string; playing: string; variants: MasterVariant[] } | null>(null)
  // A quality switch in Safari's own HLS reloads the element: where it was,
  // and whether it was playing, to put back once the new rendition is in.
  // The load's own pause, time and `ended` events aren't the user's while it's
  // set. A seek made meanwhile updates `t`.
  const switchRef = useRef<{ t: number; wasPaused: boolean } | null>(null)
  const selectedQualityRef = useRef(-1)

  const { setPlayheadTime, seekTarget, setActiveAnnotation } = useReviewStore()

  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [buffered, setBuffered] = useState(0)
  const [volume, setVolumeState] = useState(1)
  const [isMuted, setIsMuted] = useState(false)
  const [playbackRate, setPlaybackRateState] = useState(1)
  // Loading a new source resets the element to its default rate without a
  // `ratechange` the label could follow, so the chosen rate is put back on it.
  const playbackRateRef = useRef(1)
  // When the frame clock last wrote the display, as a `performance.now()`
  // stamp. `timeupdate` reads it to tell a running clock from a stalled one.
  // -Infinity until the first frame, so a clock that has never run never looks
  // alive, whatever the page's clock reads.
  const lastFrameRef = useRef(Number.NEGATIVE_INFINITY)
  const [qualityLevels, setQualityLevels] = useState<QualityLevel[]>([])
  const [currentQuality, setCurrentQuality] = useState(-1) // -1 = no active rung reported
  const [selectedQuality, setSelectedQuality] = useState(-1) // -1 = auto
  const [isLoading, setIsLoading] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Ends the current intent to play: disarms an armed retry and invalidates a
  // play() that has not settled yet. Removes the listener from the element the
  // retry was armed on and never reads videoRef.current, which React has
  // already nulled by the time a passive effect cleanup runs on unmount.
  const cancelPlayRetry = useCallback(() => {
    playIntentRef.current += 1
    const armed = playRetryRef.current
    if (!armed) return
    playRetryRef.current = null
    armed.video.removeEventListener('canplay', armed.onCanPlay)
  }, [])

  // Sync playhead to store at ~4fps to avoid excessive re-renders
  useEffect(() => {
    if (detached) return
    syncIntervalRef.current = setInterval(() => {
      const video = videoRef.current
      if (video && !video.paused) {
        setPlayheadTime(video.currentTime)
      }
    }, 250)
    return () => {
      if (syncIntervalRef.current) clearInterval(syncIntervalRef.current)
    }
  }, [setPlayheadTime, detached])

  // Follow the picture frame by frame while playing. `timeupdate` alone fires
  // only every 250-330 ms in Chrome (7-8 frames at 25 fps), so the timecode
  // moved in steps and jumped when the final update on pause caught up.
  // requestVideoFrameCallback reports each presented frame; requestAnimationFrame
  // is the fallback where it is missing.
  //
  // A detached pane is skipped: no compare code reads its time, so the clock
  // would re-render both panes once per frame for nothing.
  useEffect(() => {
    if (!isPlaying || detached) return
    const video = videoRef.current
    if (!video) return
    let stopped = false
    if (canFollowFrames(video)) {
      let handle = 0
      const clock = frameClock(video)
      const onFrame = (_now: number, meta: { mediaTime: number }) => {
        if (stopped) return
        lastFrameRef.current = performance.now()
        setCurrentTime(clock(meta.mediaTime))
        handle = requestFrame(video, onFrame)
      }
      handle = requestFrame(video, onFrame)
      return () => {
        stopped = true
        cancelFrame(video, handle)
      }
    }
    let raf = 0
    const tick = () => {
      if (stopped) return
      lastFrameRef.current = performance.now()
      setCurrentTime(video.currentTime)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      stopped = true
      cancelAnimationFrame(raf)
    }
  }, [isPlaying, detached])

  // React to external seek requests (e.g. clicking comment timecode)
  useEffect(() => {
    if (detached) return
    if (!seekTarget) return
    const video = videoRef.current
    if (!video) return
    const dur = video.duration
    // Allow seek even if duration isn't fully resolved yet (NaN/0)
    if (dur && Number.isFinite(dur)) {
      const clamped = Math.max(0, Math.min(seekTarget.time, dur))
      if (switchRef.current) switchRef.current.t = clamped
      video.currentTime = clamped
      setCurrentTime(clamped)
      if (seekTarget.pause) {
        cancelPlayRetry()
        video.pause()
        setIsPlaying(false)
      } else if (seekTarget.play) {
        // Land and play (fork): a transcript line double-clicked.
        void video.play().then(() => setIsPlaying(true)).catch(() => {})
      }
    } else {
      // Queue seek for after metadata loads
      const onLoaded = () => {
        const d = video.duration
        if (d && Number.isFinite(d)) {
          const clamped = Math.max(0, Math.min(seekTarget.time, d))
          video.currentTime = clamped
          setCurrentTime(clamped)
          if (seekTarget.pause) {
            cancelPlayRetry()
            video.pause()
            setIsPlaying(false)
          } else if (seekTarget.play) {
            void video.play().then(() => setIsPlaying(true)).catch(() => {})
          }
        }
        video.removeEventListener('loadedmetadata', onLoaded)
      }
      video.addEventListener('loadedmetadata', onLoaded)
      return () => video.removeEventListener('loadedmetadata', onLoaded)
    }
  }, [seekTarget, detached, cancelPlayRetry])

  // Fullscreen change listener.
  //
  // Three sources, because the modes report differently: the standard event,
  // Safari's prefixed one (iPadOS, desktop), and the video element's own
  // begin/end events, which are the ONLY signal on an iPhone, where the
  // picture goes fullscreen through the native player rather than the document.
  useEffect(() => {
    const doc = document as Document & { webkitFullscreenElement?: Element | null }
    const video = videoRef.current
    const readDoc = () => setIsFullscreen(!!(document.fullscreenElement || doc.webkitFullscreenElement))
    const enter = () => setIsFullscreen(true)
    const leave = () => setIsFullscreen(false)
    document.addEventListener('fullscreenchange', readDoc)
    document.addEventListener('webkitfullscreenchange', readDoc)
    video?.addEventListener('webkitbeginfullscreen', enter)
    video?.addEventListener('webkitendfullscreen', leave)
    return () => {
      document.removeEventListener('fullscreenchange', readDoc)
      document.removeEventListener('webkitfullscreenchange', readDoc)
      video?.removeEventListener('webkitbeginfullscreen', enter)
      video?.removeEventListener('webkitendfullscreen', leave)
    }
  }, [])

  // Safari's own HLS (fork, #386). The element plays the master playlist
  // (Auto); the quality menu lists its renditions, read from the master
  // itself (a few hundred bytes), since Safari exposes none. Which one Auto
  // is showing is told from the decoded picture's size, and only where
  // exactly one rendition has that size. Returns its cleanup.
  const startNative = useCallback((video: HTMLVideoElement, src: string) => {
    const master = new URL(src, window.location.href).toString()
    const state = { master: src, playing: src, variants: [] as MasterVariant[] }
    nativeRef.current = state
    let disposed = false
    const showing = () => {
      if (disposed || selectedQualityRef.current !== -1) return
      const shown = variantForPicture(state.variants, video.videoWidth, video.videoHeight)
      if (shown !== -1) noteNativeHeight(state.variants[shown].height)
      setCurrentQuality(shown)
    }
    video.addEventListener('resize', showing)
    // Where to open (the universal playhead), once the stream's length is known.
    const startAt = startAtRef.current?.() ?? null
    const onMeta = () => {
      if (startAt === null || !(startAt > 0)) return
      const to = Math.min(startAt, video.duration || startAt)
      // Opened there already (EXT-X-START): no seek.
      if (Math.abs(video.currentTime - to) > 0.001) video.currentTime = to
    }
    video.addEventListener('loadedmetadata', onMeta, { once: true })
    // Asked for metadata only, Safari's own player stops there and has no
    // picture to show until something plays or seeks; a video opened at its
    // start stayed blank. `auto` lets it load the first frame (Safari buffers
    // a little ahead, not the film).
    video.preload = 'auto'
    // Opened straight at its place, on the rendition last shown (lib/hls-master),
    // once the master is here; anything wrong with that, the stream as it is.
    const height = lastNativeHeight()
    const direct = (startAt !== null && startAt > 0) || height !== null
    let started = false
    const plain = () => {
      if (disposed) return
      started = true
      video.removeEventListener('error', onDirectError)
      video.src = src
    }
    const onDirectError = () => {
      if (disposed || nativeRef.current !== state || selectedQualityRef.current !== -1) return
      setError(null)
      setIsLoading(true)
      plain()
    }
    const opened = () => video.removeEventListener('error', onDirectError)
    if (direct) video.addEventListener('loadedmetadata', opened, { once: true })
    else video.src = src
    const ac = new AbortController()
    fetch(master, { signal: ac.signal })
      .then((r) => (r.ok ? r.text() : ''))
      .then((text) => {
        if (disposed) return
        state.variants = parseMaster(text, master)
        if (direct && !started) {
          const playlist = openingMaster(text, master, startAt, height)
          if (playlist) {
            started = true
            video.addEventListener('error', onDirectError)
            video.src = playlistDataUrl(playlist)
          } else plain()
        }
        setQualityLevels(
          state.variants.map((v, index) => ({
            index,
            height: v.height,
            bitrate: v.bandwidth,
            label: qualityLabel(v.width, v.height, v.bandwidth),
          })),
        )
        setSelectedQuality(-1)
        setCurrentQuality(-1)
        showing()
      })
      .catch(() => {
        if (direct && !started) plain()
      })
    return () => {
      disposed = true
      ac.abort()
      video.removeEventListener('resize', showing)
      video.removeEventListener('loadedmetadata', onMeta)
      video.removeEventListener('loadedmetadata', opened)
      video.removeEventListener('error', onDirectError)
      // Let go of the stream, as hls.js does when it's destroyed. Left on, a
      // closed player kept its stream and decoder until it was collected,
      // while the next one opened the same film.
      video.removeAttribute('src')
      video.load()
    }
  }, [])

  // A quality chosen in Safari's own HLS: play that rendition's playlist (or
  // the master, for Auto), then put back the frame, and play if it was
  // playing. Volume and mute belong to the element and survive the reload;
  // the rate is put back as the new source's metadata loads.
  const switchNative = useCallback((video: HTMLVideoElement, url: string) => {
    const prev = switchRef.current
    const sw = { t: prev ? prev.t : video.currentTime, wasPaused: prev ? prev.wasPaused : video.paused }
    switchRef.current = sw
    video.src = url
    const onMeta = () => {
      if (switchRef.current !== sw) return
      const finish = () => {
        if (switchRef.current !== sw) return
        switchRef.current = null
        setCurrentTime(video.currentTime)
        if (!sw.wasPaused) void video.play().catch(() => {})
      }
      const target = Math.min(sw.t, Number.isFinite(video.duration) ? video.duration : sw.t)
      if (Math.abs(video.currentTime - target) < 1e-6) {
        finish()
        return
      }
      video.addEventListener('seeked', finish, { once: true })
      video.currentTime = target
    }
    video.addEventListener('loadedmetadata', onMeta, { once: true })
  }, [])

  // HLS + video element setup
  useEffect(() => {
    const video = videoRef.current
    if (!video || !src) return

    setError(null)
    setIsLoading(true)

    const onLoadedMetadata = () => {
      video.playbackRate = playbackRateRef.current
      setDuration(video.duration)
      setIsLoading(false)
    }

    const onTimeUpdate = () => {
      // Two writers would otherwise set the same display: the frame clock
      // writes the presented frame's `mediaTime`, and `video.currentTime` here
      // can be up to a frame behind it, so the label stepped back on screen.
      // While the clock is running this only skips the display; `timeupdate`
      // stays the writer whenever the clock cannot run. `video.paused` covers
      // the reverse shuttle, which walks `currentTime` on a paused element,
      // and the 300 ms threshold covers a hidden tab, where neither
      // requestVideoFrameCallback nor requestAnimationFrame fires.
      if (switchRef.current) return
      if (video.paused || performance.now() - lastFrameRef.current > 300) {
        setCurrentTime(video.currentTime)
      }
      // Update buffered end
      if (video.buffered.length > 0) {
        setBuffered(video.buffered.end(video.buffered.length - 1))
      }
    }

    const onPlay = () => { setIsPlaying(true); if (!detached) setActiveAnnotation(null) }
    // Settle the display AND the store on the paused position at once, within
    // a frame of the picture, so a comment written now is anchored there
    // rather than wherever a later update lands. The player's own store sync
    // is throttled and can drop this last value.
    // Paused: the frame on screen is where it is (lib/displayed-frame). The
    // timecode and the shared playhead (comments, annotations, the tools) are
    // set to it at once, so a comment begun the instant after pausing gets
    // it. If the element's own time is in another frame (it stops between
    // presented frames), it's moved into the frame on screen, so playing on,
    // stepping and everything reading the time agree with the picture. Only
    // then, and the picture doesn't change: it's the same frame, paused.
    // Only a pause from playing: after a seek the seek's frame is the target
    // (and hls.js can briefly present a later one, which lib/frame-guard
    // puts right; settling on it would undo that).
    let afterPause = false
    let settleRaf = 0
    const settleOnPicture = () => {
      if (!afterPause || switchRef.current || !video.paused || video.seeking) return
      const fps = fpsRef.current
      const t = fps ? displayedTime(video, fps) : video.currentTime
      setCurrentTime(t)
      if (!detached) setPlayheadTime(t)
      if (!fps || timeMatchesPicture(video, fps)) return
      // Its time is in another frame than the picture: moved into it, once
      // the display has refreshed, so a quick play again or a step comes
      // first and there's no seek at all. Everything that reads the frame
      // meanwhile already has the picture's.
      cancelAnimationFrame(settleRaf)
      settleRaf = requestAnimationFrame(() => {
        settleRaf = requestAnimationFrame(() => {
          if (!afterPause || switchRef.current || !video.paused || video.seeking || timeMatchesPicture(video, fps)) return
          video.currentTime = displayedTime(video, fps)
        })
      })
    }
    const onPause = () => {
      if (switchRef.current) return
      setIsPlaying(false)
      // Paused by a seek that's landing (a comment's time, a panel row):
      // that seek's frame is where it is.
      if (video.seeking) return
      afterPause = true
      settleOnPicture()
    }
    // A seek or playing again ends that pause's settling (the settling
    // seek itself included: by then it's settled).
    const endSettle = () => {
      afterPause = false
      cancelPause(video)
      cancelAnimationFrame(settleRaf)
    }
    setPictureRate(video, fpsRef.current)
    video.addEventListener('seeking', endSettle)
    video.addEventListener('play', endSettle)
    // A frame presented just after the pause (Safari shows one more): that's
    // the picture now. Followed only for a player told its rate (Review, the
    // editorial tools); others keep the element's time, as before.
    const releaseDisplayed = fpsRef.current ? trackDisplayedFrame(video, settleOnPicture) : () => {}
    const onWaiting = () => setIsLoading(true)
    const onCanPlay = () => setIsLoading(false)
    const onVolumeChange = () => {
      setVolumeState(video.volume)
      setIsMuted(video.muted)
    }
    const onEnded = () => {
      if (switchRef.current) return
      setIsPlaying(false)
      if (!detached) setPlayheadTime(video.duration)
    }
    const onError = () => {
      setIsLoading(false)
      setError('Video playback error')
    }
    const onProgress = () => {
      if (video.buffered.length > 0) {
        setBuffered(video.buffered.end(video.buffered.length - 1))
      }
    }

    video.addEventListener('loadedmetadata', onLoadedMetadata)
    video.addEventListener('timeupdate', onTimeUpdate)
    video.addEventListener('play', onPlay)
    video.addEventListener('pause', onPause)
    video.addEventListener('waiting', onWaiting)
    video.addEventListener('canplay', onCanPlay)
    video.addEventListener('volumechange', onVolumeChange)
    video.addEventListener('ended', onEnded)
    video.addEventListener('error', onError)
    video.addEventListener('progress', onProgress)

    const isHlsSource = src.includes('.m3u8')
    const engine = playbackEngine()
    nativeRef.current = null
    switchRef.current = null
    selectedQualityRef.current = -1
    let guard: { detach: () => void; stats: FrameGuardStats } | null = null
    let disposeNative: (() => void) | null = null

    // Safari's engine (fork, #386): Safari's own HLS, not hls.js. Fed by
    // hls.js (MSE) there, a seek back into a segment not yet buffered showed
    // the next segment's first frame, and a short player showed garbled green
    // frames. Safari's own player presents the frame asked for. `previous`
    // (Settings › Appearance) keeps the old path: only the quick look native.
    const native = isHlsSource && (usesNativeHls(video, steady, engine) || !Hls.isSupported())
    if (isHlsSource && !native) {
      video.dataset.engine = 'hlsjs'
      const startAt = startAtRef.current?.() ?? null
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        ...hlsStartConfig(),
        ...(startAt !== null && startAt > 0 ? { startPosition: startAt } : {}),
      })
      hlsRef.current = hls
      hls.loadSource(src)
      hls.attachMedia(video)
      if (engine === 'current') {
        guard = attachFrameGuard(video, {
          onBuffered: (fn) => {
            hls.on(Hls.Events.FRAG_BUFFERED, fn)
            return () => hls.off(Hls.Events.FRAG_BUFFERED, fn)
          },
          onResult: noteFrameCheck,
        })
      }

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        // Safari's engine on the previous path: pick one rung and keep it.
        if (steady && isWebKitOnly()) {
          const lvl = steadyLevel(data.levels.map((l: Level) => l.bitrate))
          if (lvl >= 0) {
            hls.startLevel = lvl
            hls.loadLevel = lvl
          }
        }
        const levels: QualityLevel[] = data.levels.map((level: Level, index: number) => ({
          index,
          height: level.height,
          bitrate: level.bitrate,
          // Named by the short side, as the ladder sizes a rung: a portrait
          // 1080x1920 level is 1080p (#452).
          label: qualityLabel(level.width, level.height, level.bitrate),
        }))
        setQualityLevels(levels)
        setCurrentQuality(-1) // wait for the first active rung
        setSelectedQuality(-1) // each new manifest starts in auto mode
        setIsLoading(false)
      })

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          setError(`HLS error: ${data.type}`)
          setIsLoading(false)
        }
      })

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        setCurrentQuality(data.level)
      })

      // Remember the measured bandwidth so the next video starts at the right
      // rung. hls.js samples on the same fragments, in a listener registered
      // before this one, so the estimate here already includes this fragment.
      // Compare panes don't save: two players share the link, so each measures
      // about half of it, and whichever saved last would win.
      hls.on(Hls.Events.FRAG_BUFFERED, (_event, { frag }) => {
        if (detached) return
        if (frag.type !== 'main' || frag.sn === 'initSegment' || frag.stats.aborted) return
        saveBandwidth(hls.bandwidthEstimate)
      })
    } else if (native) {
      video.dataset.engine = 'native'
      disposeNative = startNative(video, src)
    } else {
      // Direct URL (mp4, mp3, etc.)
      video.dataset.engine = 'file'
      video.src = src
    }
    // Preview builds only (lib/playback-diagnostics): nothing otherwise.
    const stopDiag = watchPlayback(video, () => ({
      engine: `${video.dataset.engine === 'native' ? "Safari's own HLS" : video.dataset.engine === 'hlsjs' ? 'hls.js' : 'file'} (${engine} path)`,
      quality: selectedQualityRef.current === -1 ? 'Auto' : `chosen rendition ${selectedQualityRef.current}`,
    }))

    return () => {
      // The element outlives this source, so a retry armed for it must not.
      cancelPlayRetry()
      video.removeEventListener('loadedmetadata', onLoadedMetadata)
      video.removeEventListener('timeupdate', onTimeUpdate)
      video.removeEventListener('play', onPlay)
      video.removeEventListener('pause', onPause)
      video.removeEventListener('waiting', onWaiting)
      video.removeEventListener('canplay', onCanPlay)
      video.removeEventListener('volumechange', onVolumeChange)
      video.removeEventListener('ended', onEnded)
      video.removeEventListener('error', onError)
      video.removeEventListener('progress', onProgress)

      guard?.detach()
      disposeNative?.()
      stopDiag()
      releaseDisplayed()
      cancelPause(video)
      cancelAnimationFrame(settleRaf)
      video.removeEventListener('seeking', endSettle)
      video.removeEventListener('play', endSettle)
      nativeRef.current = null
      switchRef.current = null
      if (hlsRef.current) {
        hlsRef.current.destroy()
        hlsRef.current = null
      }
    }
  }, [src, setPlayheadTime, cancelPlayRetry, detached, steady, startNative])

  // ─── Controls ───────────────────────────────────────────────────────────────

  const play = useCallback(() => {
    if (videoRef.current) playPicture(videoRef.current).catch(() => {
      // Autoplay may be blocked; ignore
    })
  }, [])

  const pause = useCallback(() => {
    cancelPlayRetry()
    if (videoRef.current) pausePicture(videoRef.current)
  }, [cancelPlayRetry])

  const togglePlay = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    // Every toggle supersedes the previous one: never two listeners, and a
    // toggle to pause takes the retry with it.
    cancelPlayRetry()
    if (video.paused || isPausing(video)) {
      const intent = playIntentRef.current
      playPicture(video).catch(() => {
        // Paused, re-toggled, or moved to another source while play() was
        // still pending: this rejection is not a first tap that needs a retry.
        if (intent !== playIntentRef.current) return
        // iOS/ManagedMediaSource: the first gesture often only starts buffering,
        // play() rejects without buffered data. Retry once as soon as
        // data is available, otherwise mobile always needs a second tap.
        const onCanPlay = () => {
          playRetryRef.current = null
          video.play().catch(() => {})
        }
        playRetryRef.current = { video, onCanPlay }
        video.addEventListener('canplay', onCanPlay, { once: true })
        hlsRef.current?.startLoad()
      })
    } else {
      pausePicture(video)
    }
  }, [cancelPlayRetry])

  const seek = useCallback((time: number) => {
    const video = videoRef.current
    if (!video) return
    // Mid quality switch (Safari's own HLS): where to land once it's in.
    if (switchRef.current) {
      switchRef.current.t = Math.max(0, time)
      setCurrentTime(switchRef.current.t)
      if (!detached) setPlayheadTime(switchRef.current.t)
      return
    }
    const clamped = Math.max(0, Math.min(time, video.duration || 0))
    video.currentTime = clamped
    setCurrentTime(clamped)
    if (!detached) setPlayheadTime(clamped)
  }, [setPlayheadTime, detached])

  const setPlaybackRate = useCallback((rate: number) => {
    const video = videoRef.current
    if (!video) return
    video.playbackRate = rate
    playbackRateRef.current = rate
    setPlaybackRateState(rate)
  }, [])

  const setQuality = useCallback((levelIndex: number) => {
    const n = nativeRef.current
    const video = videoRef.current
    if (n && video) {
      const url = levelIndex === -1 ? n.master : n.variants[levelIndex]?.url
      if (!url) return
      selectedQualityRef.current = levelIndex
      setSelectedQuality(levelIndex)
      // A rendition chosen is the one showing; Auto is told again from the picture.
      setCurrentQuality(levelIndex === -1 ? variantForPicture(n.variants, video.videoWidth, video.videoHeight) : levelIndex)
      if (url === n.playing) return
      n.playing = url
      switchNative(video, url)
      return
    }
    const hls = hlsRef.current
    if (!hls) return
    hls.currentLevel = levelIndex // -1 = auto
    selectedQualityRef.current = levelIndex
    setSelectedQuality(levelIndex)
  }, [switchNative])

  const setVolume = useCallback((vol: number) => {
    const video = videoRef.current
    if (!video) return
    const clamped = Math.max(0, Math.min(1, vol))
    video.volume = clamped
    video.muted = clamped === 0
  }, [])

  const toggleMute = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    video.muted = !video.muted
  }, [])

  // An iPhone has no element fullscreen at all: `Element.requestFullscreen` is
  // undefined there, so this threw "not a function" and the button did nothing.
  // Safari on iPadOS and the desktop has the prefixed element API; an iPhone
  // has only the video element's own native player. Try them in that order.
  //
  // The iPhone path shows the system player, so the annotation overlay and our
  // transport are not visible while it is up. That is a platform limit, not a
  // choice: there is no way to put custom chrome over a fullscreen video there.
  const toggleFullscreen = useCallback((containerEl: HTMLElement) => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null
      webkitExitFullscreen?: () => Promise<void> | void
    }
    const el = containerEl as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void }
    const video = videoRef.current as (HTMLVideoElement & {
      webkitEnterFullscreen?: () => void
      webkitDisplayingFullscreen?: boolean
    }) | null

    const active = !!(document.fullscreenElement || doc.webkitFullscreenElement)
    if (!active && !video?.webkitDisplayingFullscreen) {
      if (typeof el.requestFullscreen === 'function') {
        void Promise.resolve(el.requestFullscreen()).catch(() => {})
      } else if (typeof el.webkitRequestFullscreen === 'function') {
        void Promise.resolve(el.webkitRequestFullscreen()).catch(() => {})
      } else if (video && typeof video.webkitEnterFullscreen === 'function') {
        video.webkitEnterFullscreen()
      }
      return
    }
    if (typeof document.exitFullscreen === 'function') {
      void Promise.resolve(document.exitFullscreen()).catch(() => {})
    } else if (typeof doc.webkitExitFullscreen === 'function') {
      void Promise.resolve(doc.webkitExitFullscreen()).catch(() => {})
    }
  }, [])

  return {
    videoRef,
    hlsRef,
    // state
    isPlaying,
    currentTime,
    duration,
    buffered,
    volume,
    isMuted,
    playbackRate,
    qualityLevels,
    currentQuality,
    selectedQuality,
    isLoading,
    isFullscreen,
    error,
    // controls
    play,
    pause,
    togglePlay,
    seek,
    setPlaybackRate,
    setQuality,
    setVolume,
    toggleMute,
    toggleFullscreen,
  }
}
