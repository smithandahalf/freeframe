'use client'

/**
 * A quick look at one VFX shot (fork), over the tracker: plays the shot from
 * its first frame to its last, then stops or loops. Replay, loop, previous /
 * next shot; Esc or a click outside closes it.
 * Keys: Space, K or a click play/pause; Esc or × closes; ←/→ a frame back /
 * forward; ↑/↓ previous / next shot; H handles; T timecode overlay; R replay; I / O the first / last frame;
 * L loop; M sound.
 */
import { TimelineRuler } from './timeline-ruler'
import { TimelineZoom, useTimelineWindow } from './timeline-window'
import { MusicStrip } from '@/components/editorial/music-strip'
import { useInlineShot } from '@/lib/native-shot'
import { nextHear, useHear } from '@/lib/music-solo'
import * as React from 'react'
import { useWorkspacePref } from '@/hooks/use-workspace-pref'
import { isWebKitOnly } from '@/lib/hls-bandwidth'
import { frameClock } from '@/lib/frame-time'
import { createPortal } from 'react-dom'
import type { UseVideoPlayerReturn } from '@/hooks/use-video-player'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowLeftToLine, ArrowRightToLine, ChevronLeft, ChevronRight, Loader2, Pause, Play, Repeat, RotateCcw, Volume2, VolumeX, X } from 'lucide-react'
import { streamPath, useAssetStream, useStreamRecovery } from '@/hooks/use-asset-stream'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { shotOpeningReady, type ShotStartup } from '@/lib/shot-startup'
import { useQuickLookPref, useQuickLookSource } from '@/lib/quick-look-quality'
import { QualityPicker } from '@/components/editorial/quality-picker'
import { useScrub } from '@/hooks/use-scrub'
import { cn } from '@/lib/utils'
import { timecode } from '@/lib/cue-sheet'
import { HoverFrame } from '@/components/editorial/hover-frame'
import { firstFrame, ownPlayer } from '@/lib/first-frame'
import { canFollowFrames, cancelFrame, requestFrame } from '@/lib/video-frames'
import { holdShotTail, pictureTime, tailClockDelay } from '@/lib/shot-tail'
import { sealShot, type Sealed } from '@/lib/shot-fence'
import { RIDE, endsEarly, noteEnd, previewTime, rideIn, inlineShotClock, seekOncePaused, stopAhead } from '@/lib/quick-look-seek'
import { zoomStyle, type ZoomOrigin } from '@/lib/zoom-origin'
import { usePictureRate } from '@/lib/vfx'
import { FALLBACK_FPS } from '@/lib/frame-rate'

/** How long the first frame may take before it says so and offers to load again. */
const GIVE_UP = 15_000

/** A little of the cut either side, so the shot isn't cut off mid-frame. */

export interface PreviewShot {
  key: string
  title: string
  subtitle?: string
  start: number
  end: number
  /** Cut frames, shown with the length. */
  frames?: number
}

export type ShotPreviewProps = {
  startup?: ShotStartup
  assetId: string
  versionId: string | undefined
  shot: PreviewShot
  /** Frames a second of the cut, to show exactly the shot's frames. */
  fps?: number
  /** Where it zooms open from. */
  origin?: ZoomOrigin
  /** Music cues: just the timecode on the picture, no frame counter or
   *  frame count (no sync or handles either: leave those props out). */
  simple?: boolean
  /** Seconds of the cut to play before and after (music previews). */
  pad?: number
  /** A section drawn under the bar (fork): the cue's stretch under the
   *  picture, its fades as ramps (seconds). */
  section?: { label: string; fadeIn?: number; fadeOut?: number }
  /** The line under the time. */
  note?: string
  /** Frames the picture runs late against the AAF (picture sync). */
  offset?: number
  /** Change it (editors); without it the Sync buttons don't show. */
  onOffset?: (frames: number) => void
  /** Frames either side to look at with Handles on (VFX). */
  handles?: number
  /** The AAF frame of the shot's first frame, for the timecode overlay. */
  recordIn?: number
  /** Play this file instead of the cut's stream (a clip of the shot). */
  src?: string | null
  /** A button that hands back the frame on screen (seconds into the cut),
   *  e.g. for a scene's thumbnail. */
  onPickFrame?: (seconds: number) => void
  /** A cue's music under the picture (fork, components/editorial/music-strip):
   *  its waveform, and the music heard on its own. `secOf` places a record
   *  frame on this video. */
  music?: { assetId: string; cueId: string; secOf: (rec: number) => number }
  pickLabel?: string
  onPrev?: () => void
  onNext?: () => void
  onClose: () => void
}

export function ShotPreview(options: ShotPreviewProps) {
  const { assetId, versionId, src: srcOverride, shot: givenShot, offset = 0, fps: fpsGiven = FALLBACK_FPS, pad = 0 } = options
  const own = useAssetStream(srcOverride ? null : streamPath(assetId, versionId))
  const master = srcOverride ?? own.url
  // Two rates (fork): the picture's own, for its frames (steps, the shared
  // playhead): 23.976 where the AAF says "24", 25 for a 25 fps copy; and the
  // cut's frames per second of picture, as the page gives it (lib/record-
  // clock), for record frames and their timecode. A clip given in its
  // place (a link's) plays at the rate given with it.
  const fps = usePictureRate(assetId || undefined, srcOverride ? null : versionId, fpsGiven)
  const cutFps = fpsGiven || FALLBACK_FPS
  // One rung for the whole quick look, the best unless picked otherwise (fork).
  const [qualityPref, setQualityPref] = useQuickLookPref()
  const { src: picked, variants, opening: rungMaster } = useQuickLookSource(master, qualityPref)
  // Try again: the same stream, loaded afresh (a part after # isn't sent).
  const [reload, setReload] = React.useState(0)
  const src = picked && reload ? `${picked}#again-${reload}` : picked
  // The quick look opens in a dialog, whose picture is put on the page a
  // moment after the first render (fork). The player hooks the stream to the
  // video when the stream's address arrives; when that address was already
  // known (the second quick look of a cut, or a clip), it arrived before the
  // video existed, nothing was hooked up, and the picture stayed black for
  // good (the Mac app, found by the Safari test). So the address goes to the
  // player once the video is there.
  const [videoEl, setVideoEl] = React.useState<HTMLVideoElement | null>(null)
  const player = useVideoPlayer(videoEl ? src : null, {
    detached: true,
    steady: true,
    // Safari's own player opens the rung straight at the shot.
    openingMaster: rungMaster,
    // Ask hls.js for the shot's segment first. Native HLS still seeks on metadata.
    startAt: () => Math.max(0, givenShot.start + offset / cutFps - pad),
  })
  const { videoRef } = player
  useStreamRecovery(own, videoRef, player.error)
  // Native HLS can park at the right time indefinitely with no decoded
  // picture. Reopen just once, keeping the cover and the original In.
  const retried = React.useRef(false)
  React.useEffect(() => { retried.current = false }, [picked, givenShot.key])
  const recoverOpening = React.useCallback(() => {
    const v = videoRef.current
    if (retried.current || !v || v.dataset.engine !== 'native' ||
        !v.paused || !v.seeking || v.readyState !== 1 || v.buffered.length || v.error) return
    retried.current = true
    setReload(n => n + 1)
  }, [videoRef])
  const setVideo = React.useCallback(
    (el: HTMLVideoElement | null) => {
      ;(videoRef as React.MutableRefObject<HTMLVideoElement | null>).current = el
      setVideoEl(el)
    },
    [videoRef],
  )
  return <ShotTransport pictureRate={fps} options={options} player={player} src={src ?? null} videoEl={videoEl} setVideo={setVideo}
    recover={recoverOpening} openingError={own.openingError}
    retry={() => !master && own.retryOpening ? own.retryOpening() : setReload(n => n + 1)}
    quality={variants.length > 1 && <QualityPicker pref={qualityPref} variants={variants} onPick={setQualityPref} />} />
}

function setShotMuted(video: HTMLVideoElement, muted: boolean) {
  video.muted = muted
}

function borrowShotPlayback(video: HTMLVideoElement) {
  const wasMuted = video.muted
  const speed = video.playbackRate
  video.playbackRate = 1
  return () => {
    video.muted = wasMuted
    video.playbackRate = speed
  }
}

// The shared monitor already owns a stream. Borrow its element and run
// exactly the same first-frame, stop, replay and handle controls as the dialog.
export function ShotTransport({ reelTc, pictureRate: fps, options, player, src, videoEl, setVideo, retry, quality, stage, recover, openingError }: {
  reelTc?: (t: number) => string
  pictureRate: number
  options: ShotPreviewProps
  player: UseVideoPlayerReturn
  src: string | null
  videoEl: HTMLVideoElement | null
  setVideo?: React.RefCallback<HTMLVideoElement>
  openingError?: string
  retry: () => void
  quality?: React.ReactNode
  stage?: HTMLElement
  recover?: (key: string) => void
}) {
  const {
    shot: givenShot,
    onPrev,
    onNext,
    onClose,
    fps: cutFps = FALLBACK_FPS,
    origin = null,
    simple = false,
    pad = 0,
    section,
    note = 'Cut length · no handles',
    offset = 0,
    onOffset,
    handles,
    recordIn,
    onPickFrame,
    pickLabel = 'Use this frame',
    music,
  } = options
  const { videoRef } = player
  // What's heard with a cue's music (fork): the cut's sound, or the music
  // on its own once it's loaded (the picture's sound goes off then).
  const [hear, setHear] = useHear()
  const [musicReady, setMusicReady] = React.useState(false)
  const silent = !!music && hear !== 'cut' && musicReady
  const [loop, setLoop] = React.useState(() => {
    try {
      return localStorage.getItem('ff:vfx-preview-loop') === '1'
    } catch {
      return false
    }
  })
  const [muted, setMuted] = React.useState(() => {
    try {
      return localStorage.getItem('ff:vfx-preview-muted') === '1'
    } catch {
      return false
    }
  })
  const remembered = (key: string) => {
    try {
      return localStorage.getItem(key) === '1'
    } catch {
      return false
    }
  }
  const remember = (key: string, on: boolean) => {
    try {
      localStorage.setItem(key, on ? '1' : '0')
    } catch {
      // not remembered
    }
  }
  // Handles: the frames either side can be looked at (stepping, the bar);
  // playing still runs first frame to last. Overlay: timecode and frame count.
  const [extra, setExtra] = React.useState(() => remembered('ff:vfx-preview-extra'))
  const [overlay, setOverlay] = React.useState(() => remembered('ff:vfx-preview-overlay'))
  const extraFrames = handles !== undefined && extra ? Math.max(0, handles) : 0
  const extraRef = React.useRef(extraFrames)
  React.useEffect(() => {
    extraRef.current = extraFrames
  })
  const [time, setTime] = React.useState(givenShot.start)
  const loopRef = React.useRef(loop)
  // A per-video nudge (frames) when picture and AAF disagree.
  const nudge = offset
  const f1 = 1 / (fps || 24)
  const shot = React.useMemo(
    () => ({ ...givenShot, start: givenShot.start + nudge / cutFps, end: givenShot.end + nudge / cutFps }),
    [givenShot, nudge, cutFps],
  )
  const shotFrames = givenShot.frames ?? Math.max(1, Math.round((givenShot.end - givenShot.start) / f1 + 0.5))
  const native = useInlineShot(stage, videoEl, {
    asset: options.assetId, version: options.versionId, key: shot.key,
    start: shot.start, frames: shotFrames, fps,
  }, muted, loop)
  const cancelStart = React.useRef<() => void>(() => {})
  const beginRef = React.useRef<() => void>(() => {})
  const delayed = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  // A seek waiting for its pause to take (the end of the shot, seekOncePaused).
  const cancelSettle = React.useRef<() => void>(() => {})
  /**
   * Drops everything it was about to do by itself: the opening (and the play
   * after it), the seek to the last frame, the next loop. Whatever the user
   * does calls this first, and so does moving on to another shot, so nothing
   * of the old plan can move the picture afterwards.
   */
  // What's after the shot, kept from the browser while it plays: it stops on
  // the last frame by itself, however busy the page is (lib/shot-fence).
  const sealed = React.useRef<Sealed | null>(null)
  const tail = React.useRef<ReturnType<typeof holdShotTail>>(null)
  const interrupt = React.useCallback((keepStill = false) => {
    if (!keepStill) {
      tail.current?.stop()
      tail.current = null
    }
    sealed.current?.release()
    sealed.current = null
    cancelStart.current()
    cancelSettle.current()
    if (delayed.current !== null) clearTimeout(delayed.current)
    delayed.current = null
  }, [])
  const changeNudge = (by: number) => {
    onOffset?.(Math.max(-12, Math.min(12, nudge + by)))
    interrupt()
    delayed.current = setTimeout(() => begin(), 50)
  }
  const shotRef = React.useRef(shot)
  React.useEffect(() => {
    loopRef.current = loop
    shotRef.current = shot
  })

  const PAD = pad
  const padRef = React.useRef(pad)
  React.useEffect(() => {
    padRef.current = pad
  })
  const start = Math.max(0, shot.start - PAD)
  const end = shot.end + PAD
  const length = Math.max(0.001, end - start)

  const fpsRef = React.useRef(fps)
  React.useEffect(() => {
    fpsRef.current = fps
  })

  // Plays from the shot's first frame (hidden until a frame of the shot is
  // on screen, so the frame before it never flashes) and stops on its last.
  // Frames outside the shot are hidden under a black cover, not by fading
  // the video: Safari (and so the Mac app) stops reporting frames of a video
  // that can't be seen, so a hidden video never showed again (fork).
  const coverRef = React.useRef<HTMLDivElement>(null)
  // When the last frame was reported (or play began): see the clock fallback.
  const lastFrameRef = React.useRef(0)
  // When the cover went on (0: off), for the watchdog below.
  const coveredSince = React.useRef(0)
  const cover = React.useCallback((on: boolean) => {
    const opacity = on ? '1' : '0'
    if (coverRef.current && coverRef.current.style.opacity !== opacity) coverRef.current.style.opacity = opacity
    if (!on) coveredSince.current = 0
    else if (!coveredSince.current) coveredSince.current = performance.now()
  }, [])
  // Getting to the shot's first frame, covered: nothing reported now is
  // playback yet.
  const starting = React.useRef(false)
  // From opening until it plays: paused, but about to. And whether it still
  // should: a pause pressed meanwhile leaves it on the first frame.
  // Zero once the opening frame is up or the user takes over.
  const openedAt = React.useRef(0)
  const opening = React.useRef(false)
  const thenPlay = React.useRef(true)
  // How many frames each picture moved on by, lately (see onFrame).
  // Where the user has gone (the bar, a step, I/O) while it was still covered:
  // uncovered once it's there, not on the picture it's leaving.
  const uncoverThere = (v: HTMLVideoElement) => {
    if (!coveredSince.current) return
    const there = () => {
      if (v.seeking) return
      v.removeEventListener('seeked', there)
      if (!openedAt.current) cover(false)
    }
    v.addEventListener('seeked', there)
  }
  const steps = React.useRef<{ prev: number | null; recent: number[] }>({ prev: null, recent: [] })
  // The start of the last frame reported since it was asked for the shot's first.
  const reported = React.useRef<number | null>(null)
  const [waiting, setWaiting] = React.useState<'no' | 'slow' | 'stuck'>('no')
  /**
   * To the shot's first frame, and play from it. It used to play at once and
   * uncover on the first frame reported while playing, which in Safari (the
   * Mac app) was mostly the shot's second: the first went by under the cover.
   * Now it goes there paused, uncovers once that frame is on screen, and only
   * then plays.
   */
  const startup = options.startup
  const begin = React.useCallback(() => {
    const v = videoRef.current
    if (!v) return
    startup?.seek()
    // Opened already, waiting for the film's first bytes: a pause pressed
    // since still holds.
    if (!opening.current) thenPlay.current = true
    interrupt()
    cover(true)
    lastFrameRef.current = performance.now()
    const f = 1 / (fpsRef.current || 24)
    const target = Math.max(0, shotRef.current.start - padRef.current)
    const single = shotRef.current.end + padRef.current - target < f
    // Nothing on screen yet (just opened): no older picture to wait out.
    const blank = v.readyState < 2
    openedAt.current = performance.now()
    if (!v.paused) v.pause()
    steps.current = { prev: null, recent: [] }
    starting.current = true
    opening.current = true
    reported.current = null
    // The native metadata handler may have already issued exactly this seek.
    if (!v.seeking || v.currentTime !== target) v.currentTime = target
    // Safari's engine (the Mac app) can drop that first seek: the stream
    // player starts the video at 0 once it has loaded, after we jumped to the
    // shot. Left there, the picture sat before the shot under the black cover
    // for good. Jump again once it can play, while it's still short of the shot.
    const again = () => {
      if (!starting.current) return
      if (stage && !v.seeking && Math.abs(v.currentTime - target) > f / 2) {
        // A dropped backward seek can leave us *after* the target too.
        reported.current = null
        v.currentTime = target
      } else if (v.currentTime < target - 0.25) v.currentTime = target
    }
    v.addEventListener('canplay', again, { once: true })
    const early = setTimeout(again, 500)
    const late = setTimeout(again, 1500)
    let raf = 0
    let refreshes = 0
    const go = () => {
      startup?.shown()
      cancelStart.current()
      cover(false)
      lastFrameRef.current = performance.now()
      if (single) return
      // It's parked at the frame's middle, so playback has half a frame of it
      // left, and Chrome goes straight to the next one: the first frame was
      // never seen. Held uncovered for the half that's gone by, it's on
      // screen for as long as any other frame.
      // Too short to play and stop in time (two frames, or a few at 60 a
      // second): its first frame for as long as it lasts, then its last.
      const last = shotRef.current.end - f + padRef.current
      const tooShort = last + f - stopAhead(f) - target < 0.02
      const wait = (tooShort ? last - (target - f / 2) : f / 2) * 1000 - 2
      const shown = performance.now()
      let hold = 0
      let previous = shown
      let refreshed = 0
      const start = () => {
        const now = performance.now()
        const gap = now - previous
        previous = now
        if (++refreshed < 2 || (stage && !tooShort && last - target < 1.5
          ? !shotOpeningReady(now - shown, gap, wait, f * 1000)
          : now - shown < wait)) {
          hold = requestAnimationFrame(start)
          return
        }
        cancelStart.current()
        lastFrameRef.current = performance.now()
        if (!thenPlay.current || !v.paused) return
        // Moved meanwhile (a stream that started over): from the top, covered.
        if (v.seeking || Math.abs(v.currentTime - target) > f / 2) return beginRef.current()
        if (tooShort) {
          v.currentTime = last + f / 2
          if (loopRef.current) delayed.current = setTimeout(() => beginRef.current(), 2 * f * 1000)
          return
        }
        // The Mac app (fork) won't start a video with sound that wasn't
        // started by a click. Refused, it stays on the shot's first frame,
        // ready for Play.
        playOutRef.current(v)
      }
      hold = requestAnimationFrame(start)
      opening.current = true
      cancelStart.current = () => {
        opening.current = false
        cancelAnimationFrame(hold)
        cancelStart.current = () => {}
      }
    }
    // Each refresh: is the shot's first frame on screen (lib/first-frame)? A
    // frame reported there says so. Safari doesn't always report one while
    // paused, and can show the old picture for a few refreshes after a seek
    // has landed: then a few refreshes, more when there was an old picture.
    // However slow it is, it stays covered until then: a slow connection
    // shows the wait, never another shot's frame.
    let asked = 0
    let askedAt = 0
    let retriedZero = false
    const webkitInline = inlineShotClock(!!stage, isWebKitOnly(), v.dataset.engine)
    let perhapsSince = 0
    const look = (drawn: boolean) => {
      const is = firstFrame(v, { target, f, reported: reported.current, asked, retriedZero })
      if (is === 'yes') return go()
      if (is === 'wrong' && asked < 3 && performance.now() - askedAt > 250) {
        // Asked for again, 0.1 ms on: the same frame, but Chrome skips a seek
        // to the time it's already at.
        retriedZero = webkitInline && reported.current === 0
        asked++
        askedAt = performance.now()
        reported.current = null
        v.currentTime = target + asked * 0.0001
      }
      if (is !== 'perhaps') {
        refreshes = 0
        perhapsSince = 0
        return
      }
      if (!perhapsSince) perhapsSince = performance.now()
      if (drawn ? ++refreshes >= (blank ? 3 : 10) : performance.now() - perhapsSince > 1000) go()
    }
    const watch = () => {
      raf = requestAnimationFrame(watch)
      look(true)
    }
    raf = requestAnimationFrame(watch)
    // A page that isn't being drawn has no refreshes: the same question, by
    // the clock. And a few more tries, 4 s apart, if it's left somewhere
    // else; after that it only waits (and says so).
    let tries = 0
    const steady = setInterval(() => {
      look(false)
      if (starting.current && tries < 3 && performance.now() - openedAt.current > 4000 * (tries + 1)) {
        tries++
        if (!v.seeking && Math.abs(v.currentTime - target) > f / 2) v.currentTime = target
      }
    }, 250)
    cancelStart.current = () => {
      starting.current = false
      opening.current = false
      cancelAnimationFrame(raf)
      clearTimeout(early)
      clearTimeout(late)
      clearInterval(steady)
      openedAt.current = 0
      v.removeEventListener('canplay', again)
      cancelStart.current = () => {}
    }
  }, [videoRef, cover, interrupt, stage, startup])
  const playOut = (v: HTMLVideoElement) => {
    const f = 1 / (fpsRef.current || 24)
    const to = shotRef.current.end + padRef.current
    const play = () => {
      // Older streams and shots at the end of the film cannot be trimmed.
      // Protect the last picture while their audio plays out in Quick Look too.
      if (stage || (v.dataset.engine === 'hlsjs' && !sealed.current?.on())) {
        tail.current = holdShotTail(v, v.currentTime - f / 2, to, f)
      }
      void v.play().catch(() => tail.current?.stop())
    }
    sealed.current?.release()
    sealed.current = sealShot(v, {
      inline: !!stage,
      from: v.currentTime,
      to,
      rest: to - f / 2,
      start: play,
      out: () => {
        tail.current?.settle()
        sealed.current?.release()
        sealed.current = null
        if (loopRef.current) beginRef.current()
      },
    })
    // Safari's own player: as before.
    if (!sealed.current) play()
  }
  const playOutRef = React.useRef(playOut)
  React.useEffect(() => {
    playOutRef.current = playOut
  })
  const replay = () => {
    thenPlay.current = true
    begin()
  }
  React.useEffect(() => {
    beginRef.current = begin
  })

  React.useEffect(() => {
    const v = videoRef.current
    if (!v || !videoEl || !src || native.active) return
    setWaiting('no')
    openedAt.current = performance.now()
    opening.current = true
    thenPlay.current = true
    cover(true)
    if (v.readyState >= 1) begin()
    else v.addEventListener('loadedmetadata', begin, { once: true })
    // Quick Look and the workspace each bound their own recovery. A hung
    // seek can still read the requested time while no picture ever arrives.
    // Reopen once on the selected shot. Never lift the first-frame cover here.
    const recovery = recover && window.setTimeout(() => {
      if (opening.current && thenPlay.current && openedAt.current && videoRef.current === v &&
          performance.now() - openedAt.current >= 3000) recover(shot.key)
    }, 3500)
    let raf = 0
    let vfc = 0
    const frameAccurate = canFollowFrames(v)
    const bounds = () => {
      const s = shotRef.current
      const f = 1 / (fpsRef.current || 24)
      // Shot frames are [in, out): first at start - f/2 (start is half a frame in), last at end - f.
      const p = padRef.current
      return { first: Math.max(0, s.start - f / 2 - p), last: s.end - f + p, f }
    }
    const clock = frameClock(v)
    // How the page has been keeping up since it began to play: the waits
    // between its last refreshes, newest last.
    const early = endsEarly()
    let gaps: number[] = []
    let refreshedAt = 0
    let refreshes = 0
    const worstGap = () => Math.max(0, ...gaps, performance.now() - refreshedAt)
    const webkit = isWebKitOnly()
    const inlineClock = () => inlineShotClock(!!stage, webkit, v.dataset.engine)
    const rides = (f: number) => (ownPlayer(v) || inlineClock()) && !early &&
      (v.playbackRate || 1) === 1 && rideIn(f, worstGap(), refreshes)
    // Pauses, then shows the last frame by a seek: never the next shot's first.
    const stopOnLast = () => {
      const { last, f } = bounds()
      // If a trim is unavailable, keep sound running under the last
      // in-range picture. Quick Look keeps its existing native stop.
      const keepStill = tail.current?.protect() ?? false
      if (keepStill) {
        if (!v.ended && v.currentTime < last + f) return
        // The cover sits above the still. Keep the hold visible to late
        // frame callbacks until the final seek has actually painted.
        tail.current?.settle()
        cover(false)
      }
      cancelStop()
      interrupt(keepStill)
      const left = last + f - v.currentTime
      noteEnd(v, left < f ? 'ride' : 'early', last, f, worstGap())
      cancelSettle.current = seekOncePaused(v, last + f / 2)
      if (!loopRef.current) return
      // At the end of the file Safari may already have paused. A zero-delay
      // restart can replace the final seek before its picture reaches the screen.
      if (ownPlayer(v) && Math.abs(v.duration - (last + f)) < f / 2) {
        const deadline = performance.now() + 500
        const showLast = () => {
          if ((!v.paused || v.seeking || v.readyState < 2) && performance.now() < deadline) {
            delayed.current = setTimeout(showLast, 16)
            return
          }
          delayed.current = setTimeout(begin, f * 1000)
        }
        delayed.current = setTimeout(showLast, Math.max(0, left - f) * 1000)
      } else delayed.current = setTimeout(begin, Math.max(0, left) * 1000)
    }
    // At the physical end the browser pauses before the clock can stop
    // the shot. Ignore late events from a previous shot or a sealed trim.
    const onFilmEnd = () => {
      if (!v.ended || v.seeking || starting.current || sealed.current?.on()) return
      const { last, f } = bounds()
      if (v.currentTime >= last && v.currentTime <= last + 2 * f) stopOnLast()
    }
    const disconnect = (event: Event) => {
      event.preventDefault()
      thenPlay.current = false
      interrupt()
      v.pause()
      window.clearTimeout(recovery)
      cancelStop()
    }
    v.addEventListener('ff-before-reconnect', disconnect)
    v.addEventListener('ended', onFilmEnd)
    const onFrame = (_now: number, meta: { mediaTime: number }) => {
      lastFrameRef.current = performance.now()
      if (v.seeking) {
        // A frame from before the jump to the shot (fork): wait for the real
        // ones. (The jump's own can come just before it's said to be done.)
        if (starting.current) reported.current = clock(meta.mediaTime)
        vfc = requestFrame(v, onFrame)
        return
      }
      const { first, last, f } = bounds()
      if (starting.current) {
        // Under the cover: only whether it's the shot's first frame matters.
        reported.current = clock(meta.mediaTime)
        vfc = requestFrame(v, onFrame)
        return
      }
      // The frame's own time, unless it's on another clock than the
      // element's (fork: Safari's engine fed by hls.js reported times that
      // didn't match, and every frame looked "outside the shot", black).
      const mt = clock(meta.mediaTime)
      const t = inlineClock() || Math.abs(mt - v.currentTime) > 0.5 ? v.currentTime : mt
      const ex = extraRef.current * f
      const before = t < first - ex - f / 4
      const after = inlineClock() ? t >= last + ex + f : t > last + ex + f / 4
      // On the element clock a parked frame can be half a frame past its PTS.
      const parked = v.paused && t >= first - ex && t < last + ex + f
      cover(!tail.current?.held() && !parked && (before || after))
      // The frame before the last, in Chrome: it reports a frame just before
      // it's drawn, so this is the earliest word there is. (More than one
      // frame before when frames are being dropped.) Safari's own player
      // reports late, and a pause made from its report didn't always redraw
      // on the seek after it: there the clock (tick) decides, and this only
      // catches a frame past the end.
      const moved = steps.current
      if (moved.prev !== null && t > moved.prev) {
        moved.recent.push(Math.round((t - moved.prev) / f))
        if (moved.recent.length > 12) moved.recent.shift()
      }
      moved.prev = t
      // Both WebKit paths let the timer stop inside the last frame when
      // refreshes keep up. The frame callback still guards the exclusive Out.
      const byClock = ownPlayer(v) || inlineClock()
      const next = byClock ? 0 : Math.max(1, ...moved.recent)
      const due = byClock && rides(f) ? last + f : last
      if (!v.paused && !sealed.current?.on() && t + next * f >= due - f / 4) stopOnLast()
      vfc = requestFrame(v, onFrame)
    }
    if (frameAccurate) {
      vfc = requestFrame(v, onFrame)
    }
    // By the clock: at each refresh, and by a timer for the moment itself,
    // since a busy computer refreshes only every 50 ms or so and the next
    // refresh could be past the end. Safari's own player plays into the last
    // frame where there's time to stop on it (rideIn), asked again at the
    // early stop's moment, so a page that has just fallen behind stops there.
    let stopTimer: ReturnType<typeof setTimeout> | undefined
    let deadline = Infinity
    const cancelStop = () => {
      clearTimeout(stopTimer)
      deadline = Infinity
    }
    // Never postpone an already queued stop on a busy refresh. Recheck
    // the media clock when it fires in case decoding stalled.
    const armStop = (ms: number) => {
      const due = performance.now() + ms
      if (deadline <= due + 1) return
      cancelStop()
      deadline = due
      stopTimer = setTimeout(() => {
        deadline = Infinity
        stopByClock()
      }, Math.max(1, ms))
    }
    const stopByClock = () => {
      if (v.paused || v.seeking || starting.current || sealed.current?.on()) return
      const { last, f } = bounds()
      if (tail.current?.held()) {
        const remaining = (last + f - v.currentTime) * 1000 / (v.playbackRate || 1)
        if (remaining <= 0) stopOnLast()
        else armStop(inlineClock() ? tailClockDelay(remaining) : remaining)
        return
      }
      const soon = last + f - stopAhead(f) - v.currentTime
      const left = soon <= 0 && rides(f) ? last + RIDE * f - v.currentTime : soon
      if (left <= 0) stopOnLast()
      else if (left < 0.25) armStop((left * 1000) / (v.playbackRate || 1))
    }
    v.addEventListener('playing', stopByClock)
    const tick = () => {
      const now = performance.now()
      if (v.paused || v.seeking || starting.current) {
        gaps = []
        refreshes = 0
      } else if (refreshes++) {
        gaps.push(now - refreshedAt)
        if (gaps.length > 12) gaps.shift()
      }
      refreshedAt = now
      // Frames stopped being reported while playing: nothing to cover for.
      const opens = openedAt.current
      if (!opens && (!frameAccurate || (!v.paused && performance.now() - lastFrameRef.current > 400))) cover(false)
      // By the clock too: the first report can come several frames
      // after it starts, and a short shot was over by then.
      stopByClock()
      // Never stuck black (fork): the cover only hides a frame or two either
      // side of the shot. Up for over a second with the video showing the
      // shot (or not moving at all), it comes off, whatever the frame
      // reports say. The Mac app's WebKit could leave it up for good. Not
      // while it opens: then only its first frame lifts it.
      if (!opens && coveredSince.current && performance.now() - coveredSince.current > 1000 && !v.seeking && v.readyState >= 2) {
        const s = shotRef.current
        const inside = v.currentTime >= s.start - padRef.current - 0.1 && v.currentTime <= s.end + padRef.current + 0.1
        if (inside || v.paused) cover(false)
      }
      const waited = opens ? performance.now() - opens : 0
      setWaiting(waited < 600 ? 'no' : waited < GIVE_UP ? 'slow' : 'stuck')
      setTime(pictureTime(v))
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      v.removeEventListener('ff-before-reconnect', disconnect)
      v.removeEventListener('ended', onFilmEnd)
      window.clearTimeout(recovery)
      cancelAnimationFrame(raf)
      v.removeEventListener('playing', stopByClock)
      cancelStop()
      if (frameAccurate) cancelFrame(v, vfc)
      interrupt()
      opening.current = false
      v.removeEventListener('loadedmetadata', begin)
    }
  }, [videoRef, videoEl, src, shot.key, begin, cover, interrupt, recover, stage, native.active])

  const toggle = () => {
    // Pressed while it opens: about to play, so this is a pause. It still
    // goes to its first frame.
    if (opening.current) {
      thenPlay.current = !thenPlay.current
      return
    }
    interrupt()
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      // At its end, or stopped just short of it on the way to its last frame.
      if (v.currentTime >= end - Math.max(0.05, stopAhead(f1) + 0.01) || v.currentTime < start - 0.05) replay()
      else playOut(v)
    } else v.pause()
  }
  const toggleMuted = () => {
    const next = !muted
    setMuted(next)
    try {
      localStorage.setItem('ff:vfx-preview-muted', next ? '1' : '0')
    } catch {
      // not remembered
    }
  }
  const toggleLoop = () => {
    const next = !loop
    setLoop(next)
    try {
      localStorage.setItem('ff:vfx-preview-loop', next ? '1' : '0')
    } catch {
      // not remembered
    }
  }

  // A frame back or forward (paused), kept within what the preview plays.
  const stepFrame = (by: number) => {
    interrupt()
    const v = videoRef.current
    if (!v) return
    v.pause()
    const f = 1 / (fps || 24)
    const ex = extraRef.current * f
    const first = Math.max(0, shotRef.current.start - f / 2 - padRef.current - ex)
    const last = shotRef.current.end - f + padRef.current + ex
    // Land mid-frame so rounding never shows the neighbour.
    const cur = Math.round((v.currentTime - f / 2) / f) * f + f / 2
    v.currentTime = Math.min(last + f / 2, Math.max(first + f / 2, cur + by * f))
    uncoverThere(v)
  }

  // The shot's first or last frame, paused there (fork): I / O, or the buttons.
  const jumpTo = (which: 'first' | 'last') => {
    // Already on its way there: it just doesn't play on.
    if (which === 'first' && opening.current) {
      thenPlay.current = false
      return
    }
    interrupt()
    const v = videoRef.current
    if (!v) return
    v.pause()
    const s = shotRef.current
    // Half a frame into the frame (start already is), as the stepping keys
    // land: on a boundary a player may show either frame (fork).
    v.currentTime = which === 'first' ? s.start : Math.max(s.start, s.end - f1 / 2)
    uncoverThere(v)
  }

  // On to another shot: nothing planned for this one happens after the press.
  const moveOn = (to?: () => void) => {
    interrupt()
    to?.()
  }

  const onKey = (e: React.KeyboardEvent | KeyboardEvent) => {
    if (native.active) {
      const actions: Record<string, () => void> = {
        ' ': native.toggle, k: native.toggle, r: native.replay, m: toggleMuted, l: toggleLoop,
        arrowleft: () => native.seek(rel - 1), arrowright: () => native.seek(rel + 1),
        i: () => native.seek(0), o: () => native.seek(shotFrames - 1),
        home: () => native.seek(0), end: () => native.seek(shotFrames - 1),
        arrowup: () => onPrev?.(), arrowdown: () => onNext?.(),
      }
      const act = actions[e.key.toLowerCase()]
      if (act) { e.preventDefault(); act() }
      return
    }
    if (e.key === ' ' || e.key === 'k' || e.key === 'K') {
      e.preventDefault()
      toggle()
    } else if (e.key === 'h' || e.key === 'H') {
      if (handles !== undefined) toggleExtra()
    } else if (e.key === 't' || e.key === 'T') toggleOverlay()
    else if (e.key === 'r' || e.key === 'R') replay()
    else if (e.key === 'l' || e.key === 'L') toggleLoop()
    else if (e.key === 'm' || e.key === 'M') {
      // With a cue's music (fork): M steps through what you hear.
      if (music) setHear(nextHear(hear))
      else toggleMuted()
    }
    else if (e.key === 'i' || e.key === 'I' || e.key === 'Home') {
      e.preventDefault()
      jumpTo('first')
    } else if (e.key === 'o' || e.key === 'O' || e.key === 'End') {
      e.preventDefault()
      jumpTo('last')
    }
    else if (e.key === 'ArrowUp' && onPrev) {
      e.preventDefault()
      moveOn(onPrev)
    } else if (e.key === 'ArrowDown' && onNext) {
      e.preventDefault()
      moveOn(onNext)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      stepFrame(-1)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      stepFrame(1)
    }
  }

  const toggleExtra = () => {
    setExtra((v) => {
      remember('ff:vfx-preview-extra', !v)
      return !v
    })
  }
  const toggleOverlay = () => {
    setOverlay((v) => {
      remember('ff:vfx-preview-overlay', !v)
      return !v
    })
  }
  const [hover, setHover] = React.useState<{ t: number; pct: number } | null>(null)
  const seekBar = (t: number) => {
    interrupt()
    const v = videoRef.current
    if (!v) return
    v.currentTime = t
    uncoverThere(v)
  }
  const exSec = extraFrames * f1
  // The bar starts on a frame edge: `start` is half a frame into the first
  // frame shown (playback parks on frame middles).
  const barStart = Math.max(0, start - f1 / 2)
  const wholeStart = Math.max(0, barStart - exSec)
  const wholeLength = Math.max(0.001, end + exSec - wholeStart)
  const maxZoom = Math.max(0, Math.min(12, Math.floor(Math.log2(wholeLength / f1 + 1e-6))))
  const [shotZoom, setShotZoom] = useWorkspacePref<number>(stage ? 'vfx:shot-zoom' : 'preview:shot-zoom', 0, 12)
  const level = stage ? Math.min(shotZoom, maxZoom) : 0
  const { start: windowedStart, span: windowedSpan, follow: windowedFollow, aim: windowedAim, capture: windowedCapture, release: windowedRelease, root: windowedRoot, panned: windowedPanned } = useTimelineWindow(shot.key, wholeLength, time - wholeStart, level, stage ? dir=>setShotZoom(Math.min(maxZoom,Math.max(0,level+dir))) : undefined)
  const viewStart = wholeStart + windowedStart
  const viewLength = windowedSpan
  React.useEffect(() => {
    if (player.isPlaying && windowedPanned) windowedFollow()
  }, [player.isPlaying, windowedFollow, windowedPanned])
  // The bars: one press-drag-release rule with every player (hooks/use-scrub).
  const scrub = useScrub({
    previewKey: JSON.stringify([src, shot.key, start, end, exSec]),
    video: () => videoRef.current,
    // Onto the middle of the frame under the pointer, like stepping does.
    timeAt: (p) => previewTime(frameStartAt(viewStart + p * viewLength), end + exSec, f1),
    seek: seekBar,
    onHover: (h) => setHover(h),
  })
  // Frames are blocks on the bar, as in an NLE: the shot's first frame starts
  // at the In mark and its last ends at the Out mark. `grid0` is a frame
  // boundary (the shot's own start; shot.start is half a frame in).
  const grid0 = shot.start - f1 / 2
  const pct = (t: number) => ((t - viewStart) / viewLength) * 100
  const frameStartAt = (t: number) => grid0 + Math.floor((t - grid0) / f1 + 1e-6) * f1
  const nowFrame = frameStartAt(time)
  const progress = Math.max(0, Math.min(1, (nowFrame - viewStart) / viewLength))
  // Which frame of the shot is on screen (0 = its first), for the overlay.
  // Record frames into the shot: counted at the cut's rate.
  const rel = native.active ? native.frame : Math.round((time - shot.start) * cutFps)
  const outside = rel < 0 || rel >= shotFrames
  const iconBtn = 'inline-flex h-9 w-9 items-center justify-center rounded-lg text-text-secondary outline-none hover:bg-white/10 hover:text-text-primary focus-visible:outline-none disabled:opacity-30'


  React.useLayoutEffect(() => {
    if (!stage || !videoEl) return
    return borrowShotPlayback(videoEl)
  }, [stage, videoEl])
  React.useLayoutEffect(() => {
    if (native.active) interrupt()
    if (stage && videoEl) setShotMuted(videoEl, native.active || muted)
  }, [stage, videoEl, muted, native.active, interrupt])

  React.useEffect(() => {
    if (!stage) return
    const handle = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      const slider = e.target instanceof HTMLInputElement && e.target.hasAttribute('data-timeline-zoom')
      if (!slider && e.target instanceof HTMLElement && (e.target.isContentEditable ||
        e.target.closest('input,textarea,select,dialog,[role="dialog"],[role="menu"],[role="listbox"],[role="slider"]'))) return
      if (['+', '=', '-', '_', '0'].includes(e.key)) {
        e.preventDefault()
        setShotZoom(z => e.key === '0' ? 0 : Math.max(0, Math.min(maxZoom, Math.min(z, maxZoom) + ('+='.includes(e.key) ? 1 : -1))))
        return
      }
      if (slider && ![' ', 'i', 'o'].includes(e.key.toLowerCase())) return
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
      if (e.repeat && [' ', 'l', 'm', 't', 'h', 'k'].includes(e.key.toLowerCase())) {
        e.preventDefault()
        return
      }
      if (e.key === "i" || e.key === "o" || e.key.startsWith("Arrow")) windowedFollow()
      onKey(e)
    }
    document.addEventListener('keydown', handle)
    return () => document.removeEventListener('keydown', handle)
  })

  const layers = (
    <>
            <div data-shot-cover="" ref={coverRef} aria-hidden className="pointer-events-none absolute inset-0 bg-black" style={{ opacity: 0 }} />
            {overlay && (
              <div className="pointer-events-none absolute left-3 top-3 rounded-md bg-black/65 px-2 py-1 font-mono text-[13px] leading-tight text-white">
                {recordIn !== undefined && <div>{timecode(recordIn + rel, Math.round(cutFps))}</div>}
                {!simple && <div className={cn('text-[11px]', outside ? 'text-amber-300' : 'text-white/70')}>
                  {rel < 0 ? `${-rel} before the shot` : rel >= shotFrames ? `${rel - shotFrames + 1} after the shot` : `frame ${rel + 1} / ${shotFrames}`}
                </div>}
              </div>
            )}
            {extraFrames > 0 && outside && !overlay && (
              <div className="pointer-events-none absolute left-3 top-3 rounded bg-amber-500/80 px-1.5 py-0.5 text-[11px] font-medium text-black">
                {rel < 0 ? 'Before the shot' : 'After the shot'}
              </div>
            )}
            {openingError || (waiting !== 'no' && (waiting === 'stuck' || player.error)) ? (
              // Still covered: the connection is slow or gone. It opens by
              // itself if the picture comes after all.
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-white/80" role="status">
                <p>{openingError ?? 'This shot is taking a long time to load.'}</p>
                <button
                  type="button"
                  className="rounded-lg bg-white/15 px-3 py-1.5 text-white hover:bg-white/25"
                  onClick={(e) => {
                    e.stopPropagation()
                    retry()
                  }}
                >
                  Try again
                </button>
              </div>
            ) : (!src || player.isLoading || waiting !== 'no') && (
              <Loader2 className="absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 animate-spin text-white/70" />
            )}
    </>
  )
  const transport = (
    <>
          {stage && level > 0 && <TimelineRuler start={viewStart} span={viewLength} fps={1/f1}
            tc={t=>recordIn === undefined ? Math.round((t-grid0)/f1)+'f' : timecode(recordIn + Math.floor((t-grid0)*cutFps),Math.round(cutFps))}
            fit={whole=>{
              if (whole) { setShotZoom(0); return }
              windowedAim((grid0+shot.end)/2-wholeStart)
              setShotZoom(Math.max(0, Math.min(maxZoom, Math.log2(wholeLength / Math.max(f1,shot.end-grid0)))))
            }}/>}
          <div
            data-testid="preview-scrub"
            data-shot-zoom={stage ? 2 ** level : undefined}
            {...windowedCapture}
            className="group/bar relative h-1.5 cursor-pointer touch-none bg-white/10 before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
            // Hover: the frame under the pointer, small, above the bar.
            // Press and drag: scrub the picture itself, frame by frame; it
            // plays on afterwards if it was playing (the shared bar rule).
            {...scrub.handlers}
            onLostPointerCapture={() => { windowedRelease(); scrub.handlers.onLostPointerCapture?.() }}
          >
            <HoverFrame
              src={src}
              time={hover?.t ?? null}
              pct={hover?.pct ?? 0}
              fps={fps}
              label={hover && recordIn !== undefined ? timecode(recordIn + Math.round((hover.t - shot.start) * cutFps), Math.round(cutFps)) : undefined}
            />
            {extraFrames > 0 && (
              <>
                <div className="absolute inset-y-0 left-0 bg-amber-500/25" style={{ width: `${Math.min(100, Math.max(0, pct(barStart)))}%` }} />
                <div className="absolute inset-y-0 right-0 bg-amber-500/25" style={{ width: `${Math.min(100, Math.max(0, 100 - pct(end)))}%` }} />
              </>
            )}
            <div className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${progress * 100}%` }} />
            {/* The frame on screen, as a block one frame wide. */}
            <div
              data-testid="preview-frame"
              className="absolute inset-y-0 min-w-[2px] bg-white"
              style={{ left: `${Math.max(0, Math.min(100, pct(nowFrame)))}%`, width: `${Math.max(0, Math.min(100, pct(nowFrame + f1)) - Math.max(0, pct(nowFrame)))}%`, visibility: pct(nowFrame) >= 100 || pct(nowFrame + f1) <= 0 ? "hidden" : undefined }}
            />
            {(PAD > 0 || extraFrames > 0) && (
              <>
                {/* Outside the shot's frames: In ends where the first frame
                    starts; Out starts where the last frame ends. */}
                <div data-testid="preview-in" className="absolute -inset-y-0.5 w-0.5 -translate-x-full bg-amber-300" style={{ left: `${pct(grid0)}%`, display: pct(grid0) < 0 || pct(grid0) > 100 ? "none" : undefined }} title="In: start of the first frame" />
                <div data-testid="preview-out" className="absolute -inset-y-0.5 w-0.5 bg-amber-300" style={{ left: `${pct(shot.end)}%`, display: pct(shot.end) < 0 || pct(shot.end) > 100 ? "none" : undefined }} title="Out: end of the last frame" />
              </>
            )}
          </div>
          {music && (
            <div className="pt-2">
              <MusicStrip
                scrub={scrub.handlers}
                padX="px-3"
                assetId={music.assetId}
                cueId={music.cueId}
                clock={videoEl}
                secOf={music.secOf}
                view={{ from: viewStart, length: viewLength }}
                hear={hear}
                onHear={setHear}
                muted={muted}
                onReady={setMusicReady}
              />
              {section && <p className="mt-1 px-3 text-[11px] text-text-tertiary">{section.label}</p>}
            </div>
          )}
          {section && !music && (() => {
            // The cue across the same stretch as the bar above: its body, and
            // a ramp for each fade.
            const a = pct(grid0)
            const b = pct(shot.end)
            const fi = Math.min(b - a, ((section.fadeIn ?? 0) / viewLength) * 100)
            const fo = Math.min(b - a - fi, ((section.fadeOut ?? 0) / viewLength) * 100)
            const s1 = (x: number) => Math.max(0, Math.min(100, x))
            return (
              <div className="pt-2">
                {/* Lined up with the bar above, and scrubs the same way (fork):
                    click to go there, drag to scrub. */}
                <svg
                  viewBox="0 0 100 20"
                  preserveAspectRatio="none"
                  className="block h-6 w-full cursor-pointer touch-none"
                  aria-label={section.label}
                  {...scrub.handlers}
                >
                  <rect x={0} y={0} width={100} height={20} fill="rgba(255,255,255,0.05)" />
                  <polygon
                    points={`${s1(a)},20 ${s1(a + fi)},2 ${s1(b - fo)},2 ${s1(b)},20`}
                    fill="rgba(52,211,153,0.35)"
                    stroke="rgb(52,211,153)"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                  <line x1={s1(pct(nowFrame))} x2={s1(pct(nowFrame))} y1={0} y2={20} stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                </svg>
                <p className="mt-0.5 flex flex-wrap gap-x-3 px-3 text-[11px] text-text-tertiary">
                  <span>{section.label}</span>
                  {section.fadeIn ? <span>fade in {section.fadeIn.toFixed(1)} s</span> : <span>no fade in</span>}
                  {section.fadeOut ? <span>fade out {section.fadeOut.toFixed(1)} s</span> : <span>no fade out</span>}
                </p>
              </div>
            )
          })()}
          {/* No focus boxes on these: the keys drive the player, not the buttons. */}
          <div className="flex flex-wrap items-center gap-1 px-3 py-2 [&_button]:outline-none [&_button:focus-visible]:outline-none">
            {!stage && <button type="button" className={iconBtn} onClick={() => moveOn(onPrev)} disabled={!onPrev} title="Previous shot (↑)">
              <ChevronLeft className="h-4 w-4" />
            </button>}
            <button type="button" className={iconBtn} onClick={toggle} title="Play / pause (Space, K, or click the picture)">
              {player.isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>
            <button type="button" className={iconBtn} onClick={replay} title="Replay (R)">
              <RotateCcw className="h-4 w-4" />
            </button>
            <button type="button" className={iconBtn} onClick={() => jumpTo('first')} title="First frame of the shot (I)">
              <ArrowLeftToLine className="h-4 w-4" />
            </button>
            <button type="button" className={iconBtn} onClick={() => jumpTo('last')} title="Last frame of the shot (O)">
              <ArrowRightToLine className="h-4 w-4" />
            </button>
            <button
              type="button"
              className={cn(iconBtn, loop && 'bg-accent/20 text-accent hover:bg-accent/30 hover:text-accent')}
              onClick={toggleLoop}
              aria-pressed={loop}
              title="Loop (L)"
            >
              <Repeat className="h-4 w-4" />
            </button>
            {!stage && <button type="button" className={iconBtn} onClick={() => moveOn(onNext)} disabled={!onNext} title="Next shot (↓)">
              <ChevronRight className="h-4 w-4" />
            </button>}
            <button
              type="button"
              className={cn(iconBtn, muted && 'text-text-tertiary')}
              onClick={toggleMuted}
              aria-pressed={!muted}
              title={muted ? 'Sound off (M)' : 'Sound on (M)'}
            >
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
            {handles !== undefined && (
              <button
                type="button"
                onClick={toggleExtra}
                aria-pressed={extra}
                title={`Handles: look at ${handles} frames either side with the arrows or the bar; playing still runs first frame to last (H)`}
                className={cn('h-9 rounded-lg px-2 text-xs font-medium text-text-secondary hover:bg-white/10', extra && 'bg-accent/20 text-accent hover:bg-accent/30')}
              >
                Handles
              </button>
            )}
            <button
              type="button"
              onClick={toggleOverlay}
              aria-pressed={overlay}
              title={simple ? 'Timecode on the picture (T)' : 'Timecode and frame counter on the picture (T)'}
              className={cn('h-9 rounded-lg px-2 text-xs font-medium text-text-secondary hover:bg-white/10', overlay && 'bg-accent/20 text-accent hover:bg-accent/30')}
            >
              TC
            </button>
            {onOffset && <span
              className="ml-2 inline-flex items-center gap-0.5 rounded-md bg-white/5 px-1 text-[11px] text-text-tertiary"
              title="Picture sync for this cut (found by looking at the cuts; nudge it if it's off). Applies to every preview and the VFX tab."
            >
              <button type="button" onClick={() => changeNudge(-1)} className="rounded px-1 hover:bg-white/10 hover:text-text-primary">−1f</button>
              <span className={cn('w-14 text-center', nudge !== 0 && 'text-amber-300')}>Sync {nudge > 0 ? '+' : ''}{nudge}f</span>
              <button type="button" onClick={() => changeNudge(1)} className="rounded px-1 hover:bg-white/10 hover:text-text-primary">+1f</button>
            </span>}
            {onPickFrame && (
              <button
                type="button"
                onClick={() => onPickFrame(videoRef.current?.currentTime ?? time)}
                className="ml-1 h-9 rounded-lg bg-accent/15 px-2.5 text-xs font-medium text-accent hover:bg-accent/25"
              >
                {pickLabel}
              </button>
            )}
            <span className="ff-shot-duration ml-auto text-right font-mono text-xs text-text-tertiary max-sm:w-full">
              {Math.max(0, time - start).toFixed(1)}s / {length.toFixed(1)}s
              {shot.frames !== undefined && !simple && <span className="ml-1.5">· {shot.frames}f</span>}
              <span className="block font-sans text-[10px] uppercase tracking-wider text-text-tertiary/70">
                {note}
              </span>
            </span>
          </div>
    </>
  )
  if (stage) return (
    <div ref={windowedRoot} className="ff-shot-controls min-w-0" data-inline-shot={shot.key}>
      {createPortal(<div className="absolute inset-0 z-10 cursor-pointer" onClick={native.active ? native.toggle : toggle}>{!native.active && layers}</div>, stage)}
      <div className="flex items-center gap-2 text-xs">
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono tabular-nums text-text-primary">
            {recordIn !== undefined ? timecode(recordIn + rel, Math.round(cutFps)) : shot.title}
          </div>
          <div className="truncate text-text-tertiary" title={shot.subtitle}>{shot.subtitle}</div>
        </div>
        {native.available && <div role="group" aria-label="VFX playback" className="flex rounded-lg bg-black/30 p-0.5">
          {['Web', 'Native'].map((name, i) => <button key={name} type="button"
            aria-pressed={native.active === !!i} className="rounded-md px-2 py-1 text-text-secondary hover:bg-white/10 aria-pressed:bg-white/15 aria-pressed:text-text-primary"
            onClick={() => native.select(!!i)}>{name}</button>)}
        </div>}
        {!native.active && quality}
        <button type="button" className="rounded border border-border px-2 py-1 hover:bg-bg-hover"
          title="Return to the full timeline (Esc)" onClick={onClose}>Longplay</button>
      </div>
      {native.notice && <div role="status" className="text-xs text-amber-300">{native.notice}</div>}
      {native.active ? <fieldset disabled={!native.ready} className="min-w-0 text-xs">
        <input className="w-full" aria-label="Native shot frame" type="range" min={0} max={shotFrames-1}
          value={rel} onChange={e => native.seek(Number(e.currentTarget.value))}/>
        <div className="flex flex-wrap items-center gap-3 py-1">
          <button type="button" onClick={() => native.seek(rel-1)} disabled={!rel} aria-label="Previous frame">‹</button>
          <button type="button" onClick={native.toggle}>{native.playing ? 'Pause' : 'Play'}</button>
          <button type="button" onClick={() => native.seek(rel+1)} disabled={rel === shotFrames-1} aria-label="Next frame">›</button>
          <button type="button" onClick={native.replay}>Replay</button>
          <button type="button" onClick={toggleLoop} aria-pressed={loop}>{loop ? 'Loop on' : 'Loop'}</button>
          <button type="button" onClick={toggleMuted}>{muted ? 'Unmute' : 'Mute'}</button>
          <span className="ml-auto tabular-nums">{native.ready ? (rel+1)+' / '+shotFrames : 'Opening…'}</span>
        </div>
      </fieldset> : <>
      <div className="ff-shot-zoom flex items-center gap-x-3 text-xs">
        {reelTc && <span className="font-mono" title="Reel timecode">Reel {reelTc(time)}</span>}
        {maxZoom > 0 && <TimelineZoom label="Zoom the shot" level={level} max={maxZoom} change={setShotZoom} follow={windowedPanned ? windowedFollow : undefined}/>}
      </div>
      {transport}
      </>}
    </div>
  )
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 animate-fade-in bg-black/70 backdrop-blur-sm" />
        <Dialog.Content
          onKeyDown={onKey}
          aria-describedby={undefined}
          tabIndex={-1}
          // Focus the preview itself, not the close button (no ring on open).
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            ;(e.currentTarget as HTMLElement | null)?.focus?.()
          }}
          style={zoomStyle(origin)}
          className="fixed left-1/2 top-1/2 z-50 w-[min(960px,96vw)] max-h-[96dvh] overflow-y-auto -translate-x-1/2 -translate-y-1/2 animate-zoom-open overflow-hidden rounded-2xl border border-white/10 bg-[#141418] shadow-2xl outline-none"
        >
          <div className="flex items-center gap-3 px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="truncate font-mono text-sm text-text-primary">{shot.title}</Dialog.Title>
              {shot.subtitle && <p className="truncate text-xs text-text-tertiary">{shot.subtitle}</p>}
            </div>
            {quality}
            <Dialog.Close className={iconBtn} aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <div className="relative aspect-video w-full bg-black" onClick={toggle}>
            <video ref={setVideo} preload="auto" playsInline muted={muted || silent} className="block h-full w-full object-contain" />
            {layers}
          </div>
          {transport}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
