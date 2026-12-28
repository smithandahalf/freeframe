import { isWebKitOnly } from '@/lib/hls-bandwidth'
import { RIDE, endsEarly, noteEnd, rideIn, stopAhead, watchPace } from '@/lib/quick-look-seek'
import { canFollowFrames, cancelFrame, requestFrame, type FrameCb } from '@/lib/video-frames'
import { frameClock, isPlaylistSrc } from '@/lib/frame-time'
import { shotFence } from '@/lib/shot-fence'

/**
 * Play one stretch of the cut and stop on its last frame (fork): a
 * double-clicked row in the Cut List, Opticals or the Picture tabs.
 *
 * It starts on the shot's first frame exactly as I does: the middle of that
 * frame, never the edit point itself. The edit point is the frame's very
 * start, and as a floating-point time it can fall a hair before the frame:
 * Safari's player (the Mac app) then lands on the frame before it, the last
 * frame of the previous shot, and played from there. Chrome rounded it the
 * other way. A frame's middle is that frame in every engine.
 *
 * With hls.js (Chrome), playback starts only once the first frame is on
 * screen: the frame presented after the seek, read from its media time,
 * whichever side of `seeked` it comes (hls.js can present a later frame,
 * which lib/frame-guard puts right). With Safari's own player (Safari, the
 * Mac app), whose seeks land on the frame asked for, it seeks and plays in
 * the double-click itself, as Safari only lets a video with sound start
 * there; playback starts from that frame.
 *
 * It ends on the shot's last frame without presenting the next shot's
 * first: each frame presented while it plays is checked. It pauses as the
 * last frame is presented. If the next presentation would skip past the
 * last frame (frames being dropped: judged from the last quarter second, so
 * an early hiccup doesn't cut a long shot short), it pauses a frame or two
 * early and shows the last frame by a seek inside the shot.
 *
 * In WebKit (the Mac app) that seek takes about 0.2 s on a feature, with the
 * frame before the last on screen meanwhile: the picture catches just before
 * the end. So there, where there's time for it, it plays into the last frame
 * and pauses on it by the clock (rideIn in lib/quick-look-seek).
 *
 * With hls.js none of that is needed as a rule: while the shot plays
 * there's nothing after it for the browser to show, and it stops on the last
 * frame by itself (lib/shot-fence). What's above is for until that's in place,
 * and where it can't be.
 *
 * One section at a time: a new one, a seek away, or a pause by hand ends
 * the watch.
 */

/** The browser has read, and perhaps decoded, less than this ahead, s. */
const AHEAD = 1.5

let stop: (() => void) | null = null

export function clearSectionStop() { stop?.() }

/** For tests: end any section being watched. */
export function __resetPlaySection() {
  stop?.()
}

export function playSection(
  video: HTMLVideoElement | null | undefined,
  seek: (t: number) => void,
  a: number,
  b: number,
  fps: number,
  sequence?: {signal:AbortSignal; done:(complete:boolean)=>void},
): void {
  stop?.()
  const f = 1 / (fps > 0 ? fps : 24)
  const first = a + f / 2
  // The last frame's start, and its middle, where the section ends.
  const lastStart = Math.max(a, b - f)
  const rest = lastStart + f / 2
  if (!video) {
    seek(first)
    return
  }
  const v = video
  // Voice auditions follow the audio clock. A paused HLS seek can land on
  // the requested audio time while presenting the previous picture. Waiting
  // for another picture before playing would stall the entire sample queue.
  const frames = !sequence && canFollowFrames(v)
  let ended = false
  let handle: number | null = null
  // The fallbacks' clock: half a frame. Timers, not animation frames: a page
  // can stop rendering (seen in WebKit) while the video still plays.
  let timer: ReturnType<typeof setTimeout> | undefined
  const half = Math.max(4, 500 * f)
  let playing = false
  // hls.js or a file: the presented frames' times are on the element's clock.
  const exact = !isPlaylistSrc(v)
  // What's after the shot, kept from the browser: `sealed` once it is.
  let fence = exact ? shotFence(v) : null
  let sealed = false
  let sealTimer: ReturnType<typeof setTimeout> | undefined
  // Sought away from by hand while it is: by the element's own time.
  const onAway = () => {
    if (!sealed || ended) return
    const at = frameOf(v.currentTime)
    if (at < 0 || at > lastFrame) end()
  }
  const unseal = () => {
    clearTimeout(sealTimer)
    v.removeEventListener('seeking', onAway)
    // Once: by the time it's told again, another shot can have it.
    fence?.open()
    fence = null
  }
  const webkit = isWebKitOnly()
  let stopTimer: ReturnType<typeof setTimeout> | undefined
  let pace: ReturnType<typeof watchPace> | null = null
  let finished = false
  const cancel = () => { end(); v.pause() }
  const end = () => {
    if (ended) return
    sequence?.signal.removeEventListener('abort', cancel)
    if (!finished) sequence?.done(false)
    pace?.stop()
    pace = null
    ended = true
    if (handle !== null) cancelFrame(v, handle)
    handle = null
    clearTimeout(timer)
    clearTimeout(stopTimer)
    unseal()
    v.removeEventListener('seeked', onSeeked)
    v.removeEventListener('pause', onPause)
    if (stop === end) stop = null
  }
  sequence?.signal.addEventListener("abort", cancel, {once:true})
  stop = end

  // Frame indexes from the section's start. A time (the element's, aimed at
  // a frame's middle) is in the frame it falls in; a presented frame's media
  // time is that frame's start, which engines round (Chrome to the
  // microsecond, a hair before the frame), or in WebKit, after a seek, the
  // time asked for, the frame's middle. Rounding to the nearest start took
  // half of those for the next frame, and the shot never played.
  const frameOf = (t: number) => Math.floor((t - a) / f + 1e-6)
  const presentedFrame = (mediaTime: number) => Math.floor((mediaTime - a) / f + 0.25)
  const lastFrame = frameOf(lastStart)

  // Ends on the last frame. Normally that frame is on screen as it pauses,
  // and the time is only brought into the same frame. Otherwise (the next
  // presentation would have skipped past it, or did) the last frame is shown
  // by a seek, made once the pause has taken: in Safari a seek made in the
  // same moment as the pause completed without redrawing the picture.
  const finish = (onLast: boolean) => {
    if (webkit) noteEnd(v, v.currentTime >= lastStart ? 'ride' : 'early', lastStart, f, pace?.gap() ?? 0)
    finished = true
    end()
    if (sequence) {
      const next = () => {
        if (!sequence.signal.aborted) sequence.done(!stop && v.paused)
      }
      if (v.paused) queueMicrotask(next)
      else {
        v.addEventListener('pause', next, {once:true,signal:sequence.signal})
        v.pause()
      }
      return
    }
    const settle = () => {
      if (Math.abs(v.currentTime - rest) > 1e-6) v.currentTime = rest
    }
    // Even on the last frame: Chrome reports a frame just before it's drawn,
    // and a pause made then can leave the one before on screen; Safari can
    // draw one more after it. Its own player keeps still once paused.
    if (onLast && !exact && frameOf(v.currentTime) === lastFrame) {
      v.pause()
      return
    }
    if (v.paused) return settle()
    v.addEventListener('pause', settle, { once: true })
    v.pause()
  }

  // While it plays: every frame presented. How far the next presentation
  // may move on is judged from the last quarter second or so of them (1
  // frame normally; more while frames are being dropped), so a hiccup early
  // in a long shot is forgotten and the shot plays on to its last frames.
  const clock = frameClock(v)
  let prev: number | null = null
  const recent: number[] = []
  const span = Math.max(3, Math.round(1 / f / 4))
  let lastFrameAt = 0
  const onFrame: FrameCb = (_now, meta) => {
    handle = null
    if (ended) return
    // The seek still landing (Safari plays from it): not playback yet.
    if (v.seeking) {
      handle = requestFrame(v, onFrame)
      return
    }
    lastFrameAt = performance.now()
    const shown = presentedFrame(clock(meta.mediaTime))
    // Nothing to decide: it can't run on. (And on a stream handed from one
    // tool to another Safari's engine can report every frame at 0.)
    if (sealed) {
      handle = requestFrame(v, onFrame)
      return
    }
    // Seeked away by hand: leave it be.
    if (shown < 0 || shown > lastFrame + Math.ceil(0.75 / f)) return end()
    if (prev !== null && shown > prev) {
      recent.push(shown - prev)
      if (recent.length > span) recent.shift()
    }
    prev = shown
    // One frame of margin, and more while frames are being dropped: it
    // pauses a frame (or a skip) before the last and shows the last by a
    // seek inside the shot, so a skip can't present the next shot's first.
    const step = Math.max(1, ...recent)
    // Playing into the last frame: it stops once that's reported (on screen,
    // as WebKit reports it) or by the clock, whichever is first.
    if (rides() && shown < lastFrame && v.currentTime < lastStart + RIDE * f) {
      handle = requestFrame(v, onFrame)
      return
    }
    // On the last frame: stop here. Past it (frames dropped): back to it.
    if (shown >= lastFrame) return finish(shown === lastFrame)
    // The next presentation would skip past the last frame: stop now and
    // show the last frame, rather than let the next shot's be presented.
    if (shown + step >= lastFrame) return finish(false)
    handle = requestFrame(v, onFrame)
  }
  // The element's time, every animation frame: where presented frames can't
  // be followed at all, and as a safety net where their callbacks stop
  // coming (seen in WebKit on some pages: the section then never ended).
  // It only acts when no frame has been reported for a few frames' time.
  const tick = () => {
    if (ended || sealed) return
    if (frames && performance.now() - lastFrameAt < 3000 * f) {
      timer = setTimeout(tick, half)
      return
    }
    const shown = frameOf(v.currentTime)
    if (shown < 0 || shown > lastFrame + Math.ceil(0.75 / f)) return end()
    // One frame early: the element's time can run ahead of the picture.
    if (shown + 1 >= lastFrame) return finish(shown === lastFrame)
    timer = setTimeout(tick, half)
  }

  // The end by the clock too (as the quick look's): a timer for the moment
  // itself. The frames presented only say it's near once one comes, and on a
  // busy computer the next can be the following shot's. The last frame is
  // then shown by the seek, as long after as was left. A shot of two or three
  // frames is given more of its time.
  const ahead = lastFrame > 2 ? stopAhead(f) : 0.75 * f
  // No frame skipped lately, and the page keeping up.
  const never = !webkit || !exact || endsEarly()
  const rides = () => !never && (v.playbackRate || 1) === 1 && recent.every((n) => n === 1) && !!pace && rideIn(f, pace.gap(), pace.seen())
  const stopByClock = () => {
    clearTimeout(stopTimer)
    if (ended || sealed || !exact) return
    const soon = lastStart + f - ahead - v.currentTime
    const left = soon <= 0 && rides() ? lastStart + RIDE * f - v.currentTime : soon
    if (!v.seeking && !v.paused && left <= 0) {
      // Well past it: moved there by hand, which the frames see to.
      if (left > -0.5) finish(false)
      return
    }
    stopTimer = setTimeout(stopByClock, Math.min(250, Math.max(1, (left * 1000) / (v.playbackRate || 1))))
  }

  // It has played the shot out, by itself. The time is put inside the last
  // frame, which is on screen already (or is by this), and then the stream
  // goes on.
  const playedOut = () => {
    if (!fence) return
    clearTimeout(sealTimer)
    sealed = false
    v.removeEventListener('pause', onPause)
    v.addEventListener('seeked', () => {
      if (!ended) finish(false)
    }, { once: true })
    fence.seek(rest)
  }
  const has = (t: number) => Array.from({ length: v.buffered.length }, (_, i) => i).some((i) => v.buffered.start(i) <= t && t < v.buffered.end(i))
  /** All of the rest of the shot is there. */
  const whole = () => {
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 1e-3 && v.buffered.end(i) >= rest) return has(rest)
    return false
  }
  const lost = () => {
    if (ended) return
    sealed = false
    stopByClock()
    timer = setTimeout(tick, half)
    seal()
  }
  /** Kept from it as soon as the shot is there. The browser reads a little
   *  ahead: close to the end, it's asked for the same place again. */
  const seal = () => {
    clearTimeout(sealTimer)
    if (ended || !fence) return
    if (!whole()) {
      sealTimer = setTimeout(seal, 30)
      return
    }
    void fence.close(b, rest, lost).then((ok) => {
      if (!ok || ended) return
      sealed = true
      if (b - v.currentTime < AHEAD) fence?.seek(v.currentTime + 1e-4)
    })
  }
  const go = () => {
    if (ended || playing) return
    if (!fence || lastFrame === 0) return start()
    v.addEventListener('seeking', onAway)
    playing = true
    v.removeEventListener('seeked', onSeeked)
    if (handle !== null) cancelFrame(v, handle)
    handle = null
    clearTimeout(timer)
    const from = performance.now()
    const first = () => {
      if (ended) return
      // A long one can start: the rest is on its way.
      if (!whole() && b - a < AHEAD && performance.now() - from < 8000) {
        sealTimer = setTimeout(first, 15)
        return
      }
      if (!whole()) {
        playing = false
        start()
        seal()
        return
      }
      void fence?.close(b, rest, lost).then((ok) => {
        if (ended) return
        sealed = ok
        playing = false
        // Nothing read ahead from before: the same frame, asked for again.
        if (!ok || b - a >= AHEAD) return start()
        v.addEventListener('seeked', () => start(), { once: true })
        fence?.seek(v.currentTime + 1e-4)
      })
    }
    first()
  }
  const start = () => {
    if (ended || playing) return
    playing = true
    v.removeEventListener('seeked', onSeeked)
    if (handle !== null) cancelFrame(v, handle)
    handle = null
    clearTimeout(timer)
    if (lastFrame === 0) {
      // A one-frame shot: it's on screen.
      finish(true)
      return
    }
    v.addEventListener('pause', onPause)
    void v.play().catch(() => end())
    if (webkit && exact) pace = watchPace()
    stopByClock()
    lastFrameAt = performance.now()
    if (frames) handle = requestFrame(v, onFrame)
    timer = setTimeout(tick, half)
  }
  // Paused by hand once it plays: leave it be. Not the pause this section
  // made itself as it started (its event arrives later, as events do).
  let ownPause = false
  function onPause() {
    if (ended) return
    if (fence?.over()) return playedOut()
    if (ownPause) {
      ownPause = false
      return
    }
    end()
  }

  // The first frame on screen, then play. Frames are watched from the start,
  // whichever side of `seeked` they're presented on (events are queued
  // tasks; a frame can come first). Where the presented frame's time is on
  // the element's clock (hls.js, files), it must be the shot's first frame:
  // an earlier picture still being presented, or hls.js's later one, isn't.
  // Safari's own player reports another clock; there a frame presented once
  // the seek is done is taken (its seeks land on the frame asked for), and
  // one presented while seeking is not. With no new frame once the seek is
  // done (it came before `seeked`, or the picture didn't change), what's on
  // screen decides after the display has refreshed a few times.
  let seekDone = false
  let seeked = false // a seek of this section's (or its clicks') finished
  let last: number | null = null
  let quiet = 0
  const firstOk = (mediaTime: number) => !exact || presentedFrame(mediaTime) === 0
  const watchFirst = () => {
    if (!frames) return
    handle = requestFrame(v, (_now, meta) => {
      handle = null
      if (ended || playing) return
      last = meta.mediaTime
      if (seekDone && !v.seeking && firstOk(meta.mediaTime)) return go()
      if (seekDone && !v.seeking && !exact) return go()
      watchFirst()
    })
  }
  // Safari's own player can take a few frames' time to draw a seek's frame,
  // re-presenting the old picture meanwhile, so there a seek to another
  // frame waits for a frame presented after it; the bound (about half a
  // second of display refreshes) only keeps a picture that never redraws
  // from holding playback forever.
  const waitQuiet = () => {
    if (ended || playing || v.seeking) return
    if (++quiet < (exact || !seeked ? 4 : 30)) {
      timer = setTimeout(waitQuiet, half)
      return
    }
    // Still on another frame (hls.js; lib/frame-guard re-presents it, and
    // the watch takes the frame that comes): wait for it. In WebKit too, for
    // the data to be there; but it reports no frame for a paused seek, or an
    // older picture's late, and what it last reported mustn't hold playback
    // for good: with the data there, half a second and it plays.
    if (exact && webkit) {
      const there = [...Array(v.buffered.length).keys()].some((i) => v.buffered.start(i) <= v.currentTime && v.currentTime < v.buffered.end(i))
      if (!there || (last !== null && !firstOk(last) && quiet < 30)) {
        timer = setTimeout(waitQuiet, half)
        return
      }
    } else if (exact && last !== null && !firstOk(last)) return
    if (frameOf(v.currentTime) === 0) go()
  }
  function onSeeked() {
    if (ended || v.seeking) return
    seekDone = true
    seeked = true
    // Frames presented before this were the old picture (Safari).
    if (!exact || webkit) last = null
    if (sequence && frameOf(v.currentTime) !== 0) return end()
    if (!frames) return go()
    quiet = 0
    clearTimeout(timer)
    timer = setTimeout(waitQuiet, half)
  }

  if (!v.paused) {
    ownPause = true
    v.pause()
  }
  // At (or on its way to) the first frame's middle, where I and a click
  // put it. Not the edit point: that's where Safari shows the frame before.
  const there = Math.abs(v.currentTime - first) < f / 4
  if (!exact) {
    // Safari's own player lands its seeks on the frame asked for (every
    // seek test), and plays from where the seek lands; and Safari lets a
    // video with sound start only within the click itself. So: the seek,
    // and play() now, in the double-click.
    if (!there) seek(first)
    seekDone = true
    go()
    return
  }
  watchFirst()
  v.addEventListener('seeked', onSeeked)
  if (!there) seek(first)
  else if (!v.seeking) {
    // Already there and settled: what's on screen decides.
    seekDone = true
    quiet = 0
    timer = setTimeout(waitQuiet, half)
  }
}
