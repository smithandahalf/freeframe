/**
 * A video element's live media stream, kept from one film to the next (fork).
 *
 * Safari's engine on Apple silicon keeps about a picture's worth of memory
 * (3 MB at 1080p) for every media stream that has ever shown one, for as long
 * as the page's process lives, however it's let go: a new element or the same
 * one, emptied first or not (docs/player-memory.md). Loading, seeking and
 * changing film within one stream adds nothing. So a stream worth having again
 * isn't thrown away: it's emptied, and the next film's hls.js is given it.
 *
 * Parked, it has no hls.js (nor its worker), nothing loading, no film in its
 * buffers, and is paused; what's left is the element, its MediaSource and the
 * empty buffers. The picture it last showed stays on the element until the
 * next film's first is drawn, so it's kept out of sight until then.
 */
import Hls, { type MediaAttachingData } from 'hls.js'

interface Parked {
  data: MediaAttachingData
  /** Its buffers are empty; false: it can't be used again. */
  ready: Promise<boolean>
}
const parked = new WeakMap<HTMLVideoElement, Parked>()

/** Refreshes after a seek has landed before its picture is on screen for sure. */
const DRAWN = 3

/** For tests and the preview's lab: streams made, and handed on. */
export const streams = { made: 0, handed: 0, lost: 0 }

/** Let go of an element's stream for good. */
export function drop(video: HTMLVideoElement) {
  parked.delete(video)
  video.style.opacity = ''
  video.removeAttribute('src')
  video.querySelectorAll('source').forEach((s) => s.remove())
  video.load()
}

const idle = (b: SourceBuffer) =>
  new Promise<void>((done) => {
    if (!b.updating) return done()
    b.addEventListener('updateend', () => done(), { once: true })
  })

async function empty(ms: MediaSource, buffers: SourceBuffer[]): Promise<boolean> {
  try {
    for (const b of buffers) {
      // What it was in the middle of is dropped with the rest.
      if (ms.readyState === 'open') b.abort()
      await idle(b)
      if ((ms.readyState as string) === 'closed') return false
      b.remove(0, Infinity)
      await idle(b)
    }
    return (ms.readyState as string) !== 'closed' && buffers.every((b) => !b.buffered.length)
  } catch {
    return false
  }
}

/** Take hls.js off the element and keep its stream, empty. hls.js is destroyed.
 *  True if there's a stream to use again. */
export function park(hls: Hls, video: HTMLVideoElement): boolean {
  video.pause()
  hls.stopLoad()
  // Not attached yet (its stream was still being emptied): as it was.
  const data = hls.media ? hls.transferMedia() : null
  hls.destroy()
  if (parked.has(video)) return true
  const ms = data?.mediaSource
  const buffers = Object.values(data?.tracks ?? {}).map((t) => t?.buffer).filter((b): b is SourceBuffer => !!b)
  if (!data || !ms || ms.readyState === 'closed' || !buffers.length) {
    streams.lost++
    drop(video)
    return false
  }
  video.style.opacity = '0'
  parked.set(video, { data, ready: empty(ms, buffers) })
  return true
}

/**
 * Attach hls.js to the element: to the stream parked on it if there is one,
 * else as hls.js does. `at`: where the film is to open, s. Returns the way to
 * call it off (before `park`, when it's let go again at once).
 *
 * The element doesn't load anew, so it won't say `loadedmetadata` and
 * `loadeddata` itself: they're sent once the new film is there.
 */
export function attach(hls: Hls, video: HTMLVideoElement, at = 0): () => void {
  const p = parked.get(video)
  if (!p) {
    streams.made++
    hls.attachMedia(video)
    return () => {}
  }
  let off = false
  let raf = 0
  const say = (type: string) => video.dispatchEvent(new Event(type))
  void p.ready.then((ok) => {
    if (off) return
    parked.delete(video)
    if (!ok || p.data.mediaSource?.readyState === 'closed') {
      streams.lost++
      streams.made++
      drop(video)
      hls.attachMedia(video)
      return
    }
    streams.handed++
    const ms = p.data.mediaSource!
    // hls.js only ever makes a stream longer: a shorter film's own length, set
    // while there's nothing in it. Then to where the film opens, as a new
    // element would be.
    const length = (_e: string, d: { details: { edge: number } }) => {
      hls.off(Hls.Events.LEVEL_LOADED, length)
      try {
        if (ms.readyState === 'ended' || Array.from(ms.sourceBuffers).some((b) => b.updating)) return
        ms.duration = d.details.edge
      } catch {
        // Left as it was.
      }
      video.currentTime = Math.min(at, d.details.edge)
    }
    const first = () => {
      hls.off(Hls.Events.FRAG_BUFFERED, first)
      if (off) return
      say('durationchange')
      say('loadedmetadata')
      let drawn = 0
      let told = false
      const look = () => {
        if (off) return
        if (video.readyState >= 2 && !video.seeking) {
          if (!told) {
            told = true
            say('loadeddata')
          }
          if (++drawn >= DRAWN) {
            video.style.opacity = ''
            return
          }
        } else drawn = 0
        raf = requestAnimationFrame(look)
      }
      look()
    }
    hls.on(Hls.Events.LEVEL_LOADED, length)
    hls.on(Hls.Events.FRAG_BUFFERED, first)
    hls.attachMedia(p.data)
  })
  return () => {
    off = true
    cancelAnimationFrame(raf)
  }
}
