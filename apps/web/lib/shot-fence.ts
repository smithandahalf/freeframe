import type Hls from 'hls.js'
import type { BufferAppendingData, BufferCreatedData, Events } from 'hls.js'
import { isWebKitOnly } from './hls-bandwidth'

/**
 * Nothing after the shot (fork, #440).
 *
 * A double-clicked shot was stopped by the page, which has to be there at the
 * moment itself: a page held up for a tenth of a second as the shot ended
 * showed the next shot's first frame, and one that stopped sooner to be safe
 * cut the shot short. The browser plays on by itself either way.
 *
 * So while a shot plays, what comes after it is taken out of the browser's
 * buffer and the stream is said to end there. The browser then plays every
 * frame of it and stops on the last by itself, whatever the page is doing:
 * it has no other frame to show. Then the stream is opened again and loads on.
 *
 * Meanwhile the rest of the page is told the film's own duration, a time
 * inside the last frame once the end is reached, and nothing of the "ended".
 * A seek past the shot opens the stream first and is made as soon as it is, a
 * few milliseconds later; it reads as made at once.
 *
 * With hls.js, in Chrome's engine and Safari's (the Mac app). There, on a Mac,
 * 51 of 60 shots paused on the frame before the last until a seek had landed,
 * and with the page held up at the end 56 of 60 ran on into the next shot; with
 * this none did either. Not with Safari's own player, which has no such buffer.
 *
 * Nor for a film with B-frames (ones made before the server left them out):
 * there the last frames of a shot can need one after it to be decoded, and go
 * with it. Detect composition offsets before removing any buffered pictures.
 */
export interface ShotFence {
  /** Nothing from `end` on, s; `rest` is where it stands once there. False if it can't be done now. */
  close: (end: number, rest: number, lost: () => void) => Promise<boolean>
  /** As it was: the stream goes on. */
  open: () => void
  /** It has played to the end of what there is. */
  over: () => boolean
  /** This film's shots can't be cut out whole: not to be tried again. */
  unfit: (end?: number) => boolean
  /** A seek of the section's own, past the shims. */
  seek: (t: number) => void
}

type Player = Pick<Hls, 'on' | 'off' | 'trigger' | 'stopLoad' | 'startLoad'> & { forgetTrimmed?: (end: number) => void; readonly url?: string | null; readonly loadingEnabled?: boolean }

const fences = new WeakMap<HTMLVideoElement, ShotFence>()
/** The stream each plays, kept past a detach: a player can be handed from one
 *  view to another as it is, attached already. */
const sources = new WeakMap<HTMLVideoElement, MediaSource>()
// Separate AAC packets need not end at a video frame boundary. Never
// relax the check for a video or multiplexed buffer.
const audioBuffers = new WeakSet<SourceBuffer>()
const muxedBuffers = new WeakSet<SourceBuffer>()
// At a segment boundary Chromium can report a continuous buffer after a
// trim but decode the next keyframe in place of the last two B-frames.
// Read only fMP4 box headers, never scan the encoded media payload. A trun
// with sample composition offsets is enough to prefer the clock stop.
const reordered = new WeakSet<MediaSource>()
export function hasOffsets(data: Uint8Array, signedOnly = false): boolean {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  function boxes(start: number, end: number, depth: number): boolean {
    for (let i = start; i + 8 <= end;) {
      const size = view.getUint32(i)
      if (size < 8 || i + size > end) break
      const type = view.getUint32(i + 4)
      if (type === 0x7472756e && size >= 16 && (!signedOnly || view.getUint8(i + 8) === 1) && (view.getUint32(i + 8) & 0x800)) return true // trun
      if (depth < 2 && (type === 0x6d6f6f66 || type === 0x74726166) && // moof or traf
          boxes(i + 8, i + size, depth + 1)) return true
      i += size
    }
    return false
  }
  return boxes(0, data.byteLength, 0)
}

// A single truncated buffer may be transient. Remember only that out point
// until two different out points fail on the same MediaSource.
const suspectEnds = new WeakMap<MediaSource, Set<number>>()
export const shotFence = (video: HTMLVideoElement): ShotFence | null => fences.get(video) ?? null

/** Removing starts this much before the next shot's first frame, s: its time
 *  is rounded, either way. Far less than a frame. */
const HAIR = 0.002
/** Sound comes in pieces of its own: the last can end this much after, s. */
const TAIL = 0.1

const property = (name: 'currentTime' | 'duration' | 'seeking' | 'ended') => Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, name)

/** The tests and the preview can leave it out, to compare. */
function off(): boolean {
  if (process.env.NEXT_PUBLIC_PLAYER_HARNESS !== '1' && process.env.NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS !== '1') return false
  try {
    return window.localStorage.getItem('ff-fence') === 'off'
  } catch {
    return false
  }
}

export function attachShotFence(video: HTMLVideoElement, hls: Player, events: typeof Events, reopen?: (at: number) => void): () => void {
  const time = property('currentTime')
  const length = property('duration')
  const moving = property('seeking')
  const finished = property('ended')
  if (off() || !time?.get || !time.set || !length?.get || !moving?.get || !finished?.get) return () => {}
  const now = () => time.get!.call(video) as number
  const move = (t: number) => time.set!.call(video, t)

  let source: MediaSource | null = sources.get(video) ?? null
  let turn = 0
  let generation = 0
  let qualityRevision = 0
  const onQualityChange = () => { qualityRevision++ }
  let closed: { end: number; rest: number; lost: () => void; resume?: number } | null = null
  /** The film's own duration, while the stream says another. */
  let film: number | null = null
  /** The element's own way of being sought, if it had one (lib/keep-seeks). */
  let kept: PropertyDescriptor | undefined
  /** Asked for past the fence: made once the stream is open. */
  let pending: number | null = null
  let opening: Promise<void> | null = null
  let closing = false
  let gone = false

  const buffers = () => (source ? Array.from(source.sourceBuffers) : [])
  const busy = () => buffers().some((b) => b.updating)
  const tail = (pictureOnly = false) => Math.max(0, ...buffers().filter(b => !pictureOnly || !audioBuffers.has(b)).map((b) => (b.buffered.length ? b.buffered.end(b.buffered.length - 1) : 0)))
  /** The shot is still there to its last frame, from where it is now. */
  const whole = (rest: number) => {
    const at = now() + 1e-3
    return buffers().every((b) => {
      if (audioBuffers.has(b)) return true
      for (let i = 0; i < b.buffered.length; i++) if (b.buffered.start(i) <= at && at < b.buffered.end(i)) return b.buffered.end(i) >= rest
      return false
    })
  }
  const tick = () => new Promise<void>((done) => {
    const c = new MessageChannel()
    c.port1.onmessage = () => {
      c.port1.close()
      done()
    }
    c.port2.postMessage(0)
  })
  const until = async (ok: () => boolean, ms: number) => {
    const from = performance.now()
    // (Page time, held up or not: at least a few looks are taken.)
    for (let n = 0; n < 20 || performance.now() - from < ms; n++) {
      if (gone) return false
      if (ok()) return true
      await tick()
    }
    return ok()
  }

  const shield = () => {
    if (film !== null) return
    film = length.get!.call(video) as number
    kept = Object.getOwnPropertyDescriptor(video, 'currentTime')
    Object.defineProperty(video, 'duration', { configurable: true, get: () => film ?? (length.get!.call(video) as number) })
    Object.defineProperty(video, 'seeking', { configurable: true, get: () => pending !== null || (moving.get!.call(video) as boolean) })
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => {
        if (pending !== null) return pending
        const at = now()
        if (!closed) return at
        const position = Math.min(at, closed.rest)
        // hls.js reads currentTime immediately before detaching for recovery.
        // stopLoad() disables its normal resume, so retain that same position
        // across the clock reset, only for this sealed stream.
        if (!opening && !closing && position > 0) closed.resume = position
        return position
      },
      set: (t: number) => {
        if (closed && !opening && t < closed.end) return kept?.set ? kept.set.call(video, t) : move(t)
        pending = t
        open()
      },
    })
  }
  const unshield = () => {
    film = null
    for (const name of ['duration', 'seeking', 'currentTime'] as const) delete (video as unknown as Record<string, unknown>)[name]
    if (kept) Object.defineProperty(video, 'currentTime', kept)
    kept = undefined
  }

  // Refilling the trimmed segment can cause hls.js to replace the decoder
  // after we have already released the fence. Only that paused picture may
  // be restored. A play, another shot, or a new seek supersedes it.
  let parked: number | null = null
  let requested = false
  let retried = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let closeTimer: ReturnType<typeof setTimeout> | undefined
  const stopRetry = () => {
    clearTimeout(closeTimer)
    closeTimer = undefined
    video.removeEventListener('loadedmetadata', checkDecoder)
    clearTimeout(retryTimer)
  }
  // hls.js normally replaces the blob synchronously on sourceclose.
  // If it never does, there is no new loadedmetadata to start checkDecoder.
  // Only retry the paused shot we still own. Never reload over another URL.
  const onSourceClose = () => {
    if (!reopen || parked === null || retried || !video.paused || closeTimer !== undefined) return
    const url = video.src
    if (!url.startsWith('blob:') || (video.currentSrc && video.currentSrc !== url)) return
    closeTimer = setTimeout(() => {
      closeTimer = undefined
      if (parked === null || retried || !video.paused || video.src !== url ||
          (video.currentSrc && video.currentSrc !== url) ||
          (!requested && now() !== 0 && Math.abs(now() - parked) > 0.002)) return
      retried = true
      reopen(parked)
    }, 600)
  }
  // A reset while the trimmed segment is refilling can leave WebKit
  // with metadata but no picture. Wait until metadata arrives,
  // then allow one fresh decoder for this pause, never a retry loop.
  const checkDecoder = () => {
    retryTimer = setTimeout(() => {
      if (parked === null || !video.paused || (video.readyState >= 2 && !video.seeking) ||
          (now() !== 0 && Math.abs(now() - parked) > 0.002)) return
      // Reusing the old loader can repeat the stalled append. Let the
      // owner reopen this version with a fresh loader and starting point.
      retried = true
      reopen?.(parked)
    }, 600)
  }
  const forgetParked = () => {
    stopRetry()
    retried = false
    requested = false
    parked = null
    video.removeEventListener('play', forgetParked)
    video.removeEventListener('seeking', checkParked)
    video.removeEventListener('loadeddata', restoreParked)
    video.removeEventListener('seeked', restoreParked)
  }
  const checkParked = () => {
    // A queued seeking event from the closing source can still report
    // the old Out. The paused setter has the newer, explicit destination.
    if (closeTimer !== undefined && requested) return
    // WebKit refreshes this same picture up to 1.6 ms later.
    if (parked !== null && Math.abs(now() - parked) > 0.002) forgetParked()
  }
  const restoreParked = () => {
    // WebKit can signal loadeddata and then hang mid-seek. Keep the
    // watchdog until the seek has finished and a picture is available.
    if (video.seeking || video.readyState < 2) return
    const target = parked
    const explicit = requested
    forgetParked()
    if (target === null || !video.paused) return
    if (explicit ? Math.abs(target - now()) > 0.002 : target > 0 && now() === 0) move(target)
  }

  const park = (target: number) => {
    parked = target
    video.addEventListener('play', forgetParked)
    video.addEventListener('seeking', checkParked)
  }

  const parkEnd = () => {
    if (closed && !closing && !opening && pending === null && video.paused &&
        !video.seeking && finished.get!.call(video)) park(closed.rest)
  }
  // Before metadata, a currentTime write may change only the default
  // playback position. No seeking event is guaranteed, even for zero.
  // Retarget both the replacement loader and the pending restore.
  const pausedSeek = (event: Event) => {
    const target = (event as CustomEvent<number>).detail
    // A sourceclose precedes emptied. Until the new source attaches,
    // HAVE_ENOUGH_DATA may refer to the abandoned decoder.
    if (closeTimer !== undefined) {
      requested = true
      park(target)
      return
    }
    if (video.readyState >= 2) {
      if (parked !== null && Math.abs(target - parked) > 0.002) forgetParked()
      return
    }
    if (parked === null && (!source || video.readyState !== 0)) return
    if (parked !== null && Math.abs(target - parked) < 0.002) return
    requested = true
    park(target)
    if (source?.readyState === 'open') hls.startLoad(target)
  }
  video.addEventListener('pause', parkEnd, true)
  video.addEventListener('ff-paused-seek', pausedSeek)

  const close: ShotFence['close'] = async (end, rest, lost) => {
    forgetParked()
    const mine = ++turn
    const quality = qualityRevision
    if (opening) await opening
    const ok = () => !gone && mine === turn
    if (!ok() || !source || reordered.has(source) || source.readyState === 'closed') return false
    const total = length.get!.call(video) as number
    if (!Number.isFinite(total) || end > total - TAIL) return false
    const coveredBeforeTrim = whole(rest)
    shield()
    closed = { end, rest, lost }
    closing = true
    hls.stopLoad()
    // Something still on its way in can land just after: again, then.
    for (let i = 0; i < 4; i++) {
      // WebKit can discard the entire frame containing the removal point.
      // Starting even 1 µs early then loses the last picture and incorrectly
      // marks this out point as unsafe. At fractional rates the boundary
      // itself can round down (e.g. frame 196 at 24000/1001).
      const exactEdge = i < 2 && isWebKitOnly()
      const startOffset = exactEdge ? end + (i === 0 ? 1e-6 : 0) : end - HAIR
      // The video safety margin can remove the AAC packet straddling Out.
      // With separate buffers, cut audio only at Out, even on video retries.
      // hls.js queues removals. An idle buffer can still have a pending
      // removal that would reopen the stream after endOfStream().
      let flushed = false
      const onFlushed = (_: unknown, data: { type: string; start: number; end: number }) => {
        if (data.type !== 'audio' && data.start === startOffset && data.end === Infinity) flushed = true
      }
      hls.on(events.BUFFER_FLUSHED, onFlushed)
      let clear: boolean
      try {
        if (buffers().some(b => audioBuffers.has(b))) {
          if (i === 0) hls.trigger(events.BUFFER_FLUSHING, { startOffset: end, endOffset: Infinity, type: 'audio' })
          hls.trigger(events.BUFFER_FLUSHING, { startOffset, endOffset: Infinity, type: 'video' })
        } else {
          hls.trigger(events.BUFFER_FLUSHING, { startOffset, endOffset: Infinity, type: null })
        }
        clear = await until(() => !ok() || (flushed && !busy() && tail() <= end + TAIL), 500)
      } finally {
        hls.off(events.BUFFER_FLUSHED, onFlushed)
      }
      if (!ok()) {
        if (mine === turn) closing = false
        return false
      }
      if (!clear) continue
      // A rounded timestamp can leave the next frame. In that case use
      // the original margin before allowing the browser to play.
      if (exactEdge && tail(true) > end + 1e-9) continue
      // WebKit reports the intersection of the audio and video ranges
      // until endOfStream. For a combined track this can be hundreds of
      // milliseconds short even when the complete picture is buffered.
      // Check the finalized range before deciding the shot is unusable.
      if (isWebKitOnly() && buffers().some(b => muxedBuffers.has(b)) && source.readyState === 'open') {
        try { source.endOfStream() } catch { continue }
      }
      if (!whole(rest)) {
        // Only a complete, uninterrupted trim can implicate this Out.
        // Switching quality can empty the old buffer even when the new
        // rendition is safe to trim. Fall back for this play only.
        if (!coveredBeforeTrim || quality !== qualityRevision) break
        const failed = suspectEnds.get(source) ?? new Set<number>()
        failed.add(end)
        suspectEnds.set(source, failed)
        break
      }
      try {
        if (source.readyState === 'open') source.endOfStream()
        closing = false
        return true
      } catch {
        // It took something in just now.
      }
    }
    open()
    return false
  }

  /** The decoders were told it ends there: from here, they're told otherwise. */
  let again: (() => void) | null = null
  const freshen = (end: number) => {
    again?.()
    const at = now()
    // A later seek cancels the decoder nudge. The loader must never
    // write the original Out over a newer scrub or replay.
    const moved = () => {
      if (Math.abs(now() - at) > 1e-3) again?.()
    }
    const go = () => {
      again?.()
      if (!gone && !closed && Math.abs(now() - at) < 1) move(now() + 1e-4)
    }
    const look = () => {
      if (closed || Math.abs(now() - at) > 1e-3) return again?.()
      if (tail() > Math.min(end + 0.5, film ?? (length.get!.call(video) as number) - TAIL)) go()
    }
    again = () => {
      again = null
      hls.off(events.FRAG_BUFFERED, look)
      video.removeEventListener('seeking', moved)
      video.removeEventListener('play', go)
    }
    hls.on(events.FRAG_BUFFERED, look)
    video.addEventListener('seeking', moved)
    video.addEventListener('play', go)
  }

  function open() {
    if (opening) return
    if (!closed) return
    turn++
    closing = false
    const { end, rest } = closed
    if (parked === null && pending === null && video.paused && Math.abs(now() - rest) < 1e-3) {
      park(rest)
    }
    const owner = generation
    const idle = () => owner !== generation || !busy()
    const run = async () => {
      try {
        await until(idle, 500)
        if (gone || owner !== generation || !source) return
        if (source.readyState === 'ended') {
          // Reopen without removing the picture we just stopped on. In
          // WebKit even a tiny overlap can drop it until the next append.
          buffers()[0]?.remove(Math.max(0, source.duration - (isWebKitOnly() ? 0 : HAIR)), Infinity)
          await until(idle, 500)
          if (owner !== generation) return
        }
        if (!gone && source.readyState === 'open' && film !== null && Number.isFinite(film)) source.duration = film
      } catch {
        // hls.js puts the duration right as it loads.
      }
      if (owner === generation) {
        const to = pending
        closed = null
        pending = null
        opening = null
        unshield()
        // A reset can close the source during the await above, before
        // MEDIA_ATTACHED gets to see pending. Keep the last seek for the
        // replacement instead of restoring the former Out.
        if (!gone && source?.readyState === 'closed' && to !== null && video.paused) {
          requested = true
          park(to)
        }
        if (!gone && source?.readyState !== 'closed') {
          hls.forgetTrimmed?.(end)
          // An immediate loop already requested In while we reopened.
          // Without a pending loop, refill without seeking to the old
          // start position once the replacement fragment arrives.
          hls.startLoad(to ?? -1, to === null)
          if (to !== null) video.currentTime = to
          else freshen(end)
        }
      }
    }
    opening = run()
  }

  const onCreated = (_e: unknown, data: BufferCreatedData) => {
    const combined = data.tracks.audiovideo?.buffer
    if (combined) muxedBuffers.add(combined)
    const sound = data.tracks.audio?.buffer
    if (sound && sound !== data.tracks.video?.buffer) audioBuffers.add(sound)
  }
  const onAttached = (_e: unknown, data: { mediaSource?: MediaSource | null }) => {
    const next = data.mediaSource ?? null
    if (source === next) return
    // A recovered decoder has its own buffers and clock. Never finish an
    // old flush, restore its duration or replay its pending seek on this one.
    generation++
    turn++
    again?.()
    const previous = closed
    if (pending !== null && video.paused) {
      requested = true
      park(pending)
    }
    const notify = !opening && !closing ? previous?.lost : undefined
    closed = null
    closing = false
    opening = null
    pending = null
    if (film !== null) unshield()
    source?.removeEventListener('sourceopen', onOpened)
    source?.removeEventListener('sourceclose', onSourceClose, true)
    source = next
    if (source) sources.set(video, source)
    else sources.delete(video)
    source?.addEventListener('sourceopen', onOpened)
    source?.addEventListener('sourceclose', onSourceClose, true)
    stopRetry()
    if (source && parked !== null && video.paused && (requested || now() === 0)) {
      if (!retried && isWebKitOnly()) video.addEventListener('loadedmetadata', checkDecoder, { once: true })
      // Start at the latest request or Out. Seeking on metadata can stall
      // WebKit before it decodes anything. Only correct the clock
      // once a picture is available.
      video.addEventListener('loadeddata', restoreParked, { once: true })
      video.addEventListener('seeked', restoreParked)
      hls.startLoad(parked)
    } else if (previous && source && !hls.loadingEnabled) hls.startLoad(previous.resume ?? -1)
    notify?.()
  }
  // Opened by something else (a change of quality): the fence is down. (Told of
  // late: by then it can be this one's own, and closed again.)
  function onOpened() {
    if (!closed || opening || closing || source?.readyState !== 'open') return
    const { lost } = closed
    open()
    lost()
  }
  const onEnded = (e: Event) => {
    if (film !== null) e.stopImmediatePropagation()
  }
  source?.addEventListener('sourceopen', onOpened)
  source?.addEventListener('sourceclose', onSourceClose, true)
  function onAppend(_event: Events.BUFFER_APPENDING, { type, data }: BufferAppendingData) {
    if (source && type !== 'audio' && !reordered.has(source) && hasOffsets(data)) reordered.add(source)
  }
  hls.on(events.LEVEL_SWITCHING, onQualityChange)
  hls.on(events.BUFFER_APPENDING, onAppend)
  hls.on(events.MEDIA_ATTACHED, onAttached)
  hls.on(events.BUFFER_CREATED, onCreated)
  video.addEventListener('ended', onEnded, true)

  const fence: ShotFence = {
    close,
    open,
    unfit: (end) => {
      if (source && reordered.has(source)) return true
      const failed = source && suspectEnds.get(source)
      return !!failed && (failed.size >= 2 || (end === undefined ? failed.size > 0 : failed.has(end)))
    },
    over: () => closed !== null && !opening && (finished.get!.call(video) as boolean),
    seek: move,
  }
  fences.set(video, fence)
  return () => {
    again?.()
    // Handed on in the middle of a shot, the stream goes on as it was.
    video.removeEventListener('pause', parkEnd, true)
    video.removeEventListener('ff-paused-seek', pausedSeek)
    if (closed) open()
    forgetParked()
    if (opening) void opening.then(() => (gone = true))
    else gone = true
    if (fences.get(video) === fence) fences.delete(video)
    hls.off(events.LEVEL_SWITCHING, onQualityChange)
    hls.off(events.BUFFER_APPENDING, onAppend)
    hls.off(events.MEDIA_ATTACHED, onAttached)
    hls.off(events.BUFFER_CREATED, onCreated)
    source?.removeEventListener('sourceopen', onOpened)
    source?.removeEventListener('sourceclose', onSourceClose, true)
    video.removeEventListener('ended', onEnded, true)
  }
}

/** The browser has read, and perhaps decoded, less than this ahead, s. */
const AHEAD = 1.5

export interface Sealed {
  /** In place: it can't run on, and stops by itself. Nothing else should stop it. */
  on: () => boolean
  /** It has played out, and is being put on its last frame's middle: the pause is that. */
  over: () => boolean
  /** Done with it, however it ended: the stream goes on. */
  release: () => void
}

/**
 * Plays a shot, [from, to), with nothing after it to show. Called with its
 * first frame on screen, paused. `start` is told when to play: at once for a
 * long shot, and for a short one as soon as all of it is there. `out`: it has
 * played to its end, and is paused on its last frame, at `rest`. `lost`: it's no
 * longer in place (a change of quality), and stops as it used to; it's put back
 * if it can be. Null where it can't be done at all (Safari's own player, a film
 * with B-frames).
 */
export function sealShot(
  v: HTMLVideoElement,
  { from, to, rest, start, out, lost, inline }: { inline?: boolean; from: number; to: number; rest: number; start: () => void; out: () => void; lost?: () => void },
): Sealed | null {
  const fence = shotFence(v)
  if (!fence || fence.unfit(to)) return null
  // In WebKit, removing the tail of a combined fMP4 buffer can drop
  // hundreds of milliseconds of AAC. endOfStream then extends the reported
  // range to the picture end without restoring the missing sound. The inline
  // monitor can be unmuted mid-shot, so always protect the last picture while the untrimmed audio finishes.
  if (inline && isWebKitOnly()) {
    const source = sources.get(v)
    if (source && Array.from(source.sourceBuffers).some(b => muxedBuffers.has(b))) return null
  }
  let on = false
  let over = false
  let done = false
  let timer: ReturnType<typeof setTimeout> | undefined
  /** All of the rest of the shot is there. */
  const whole = () => {
    const b = v.buffered
    const t = v.currentTime + 1e-3
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t && b.end(i) >= rest) return true
    return false
  }
  // A reopened source can immediately signal another loss. Limit each
  // play to one recovery attempt, then let its clock stop take over.
  let attempts = 0
  const close = (then: (ok: boolean) => void) => {
    if (++attempts > 2) return then(false)
    void fence.close(to, rest, dropped).then((ok) => {
      if (done) return
      on = ok
      then(ok)
    })
  }
  const dropped = () => {
    if (done) return
    on = false
    lost?.()
    // Recovery may start a different timeline at zero. Don't trim that
    // timeline to the former shot or keep polling it after a seek away.
    if (v.currentTime >= from - HAIR && v.currentTime < to) later()
  }
  // As soon as the shot is there, as it plays. The browser reads a little
  // ahead: close to the end, it's asked for the same place again.
  const later = () => {
    clearTimeout(timer)
    if (done) return
    if (!whole()) {
      timer = setTimeout(later, 30)
      return
    }
    close((ok) => {
      if (ok && to - v.currentTime < AHEAD) fence.seek(v.currentTime + 1e-4)
    })
  }
  let opening = 0
  let openingTimeout: ReturnType<typeof setTimeout> | undefined
  const afterTrim = () => {
    if (done) return
    if (!inline || isWebKitOnly()) return start()
    // Trimming flushes Chromium's decoder after the original opening
    // check. Let the reseek paint and get a timely refresh before play.
    let previous = performance.now()
    let samples = 0
    const resume = () => {
      clearTimeout(openingTimeout)
      cancelAnimationFrame(opening)
      if (!done) start()
    }
    const ready = () => {
      if (done) return
      const now = performance.now()
      const gap = now - previous
      previous = now
      if (++samples >= 2 && gap <= 34 && !v.seeking && v.readyState >= 2) resume()
      else opening = requestAnimationFrame(ready)
    }
    openingTimeout = setTimeout(resume, 150)
    opening = requestAnimationFrame(ready)
  }
  const asked = performance.now()
  const begin = () => {
    if (done) return
    // (What was taken out of it for nothing is back.)
    const short = to - from < AHEAD
    if (!whole()) {
      if (short && performance.now() - asked < 8000) {
        timer = setTimeout(begin, 15)
        return
      }
      // A long one can start: the rest is on its way.
      start()
      if (!fence.unfit(to)) later()
      return
    }
    if (fence.unfit(to)) return start()
    close((ok) => {
      if (fence.unfit(to)) return begin()
      // Nothing read ahead from before: the same frame, asked for again.
      if (!ok || !short) return start()
      v.addEventListener(
        'seeked',
        afterTrim,
        { once: true },
      )
      fence.seek(v.currentTime + 1e-4)
    })
  }
  const onPause = () => {
    if (done || !on || !fence.over()) return
    over = true
    v.addEventListener(
      'seeked',
      () => {
        if (!done) out()
      },
      { once: true },
    )
    fence.seek(rest)
  }
  // Before anyone else's: they can ask whether the pause was this.
  v.addEventListener('pause', onPause)
  // (After it's returned: whoever asked has it by the time it starts.)
  queueMicrotask(begin)
  return {
    on: () => on,
    over: () => over,
    release: () => {
      if (done) return
      done = true
      on = false
      if (opening) cancelAnimationFrame(opening)
      clearTimeout(openingTimeout)
      v.removeEventListener('seeked', afterTrim)
      clearTimeout(timer)
      v.removeEventListener('pause', onPause)
      fence.open()
    },
  }
}
