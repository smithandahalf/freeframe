import type Hls from 'hls.js'
import type { Events, Fragment } from 'hls.js'
import { isWebKitOnly } from '@/lib/hls-bandwidth'
import { REPRESENT_AFTER, REPRESENT_AFTER_WEBKIT } from '@/lib/frame-guard'

/**
 * A paused picture at the quality playing would have (fork).
 *
 * In Auto the first segment often comes from a low rung: it's small, so the
 * picture is up quickly, and it's how the connection is measured. The ones
 * after it are sharp, but a paused player stays on the first one's picture,
 * soft, until it plays past it. So once the picture's up and nothing's
 * moving, the segment it's from is fetched again at the rung Auto has since
 * settled on, put in place of the soft one, and the same frame drawn again.
 *
 * - Nothing waits for it: opening is as quick as before.
 * - The sharp segment is fetched first, into the browser's cache, and only
 *   then put in, so there's no gap if you press Play meanwhile.
 * - Any move or Play before it's in drops it. Once per segment and rung.
 * - The place isn't changed: it's the same frame, asked for a hair later
 *   (see lib/frame-guard).
 */

/** Still for this long before it's worth fetching: not at every stop of a scrub. */
const STILL_MS = 150

const short = (w: number, h: number) => Math.min(w || h, h)

/** The fragment a time is in, at a rung whose playlist has loaded. */
export function fragmentAt(fragments: readonly Pick<Fragment, 'start' | 'duration'>[], t: number): number {
  return fragments.findIndex((f) => f.start <= t && t < f.start + f.duration)
}

const say = (m: string) => {
  const w = window as unknown as { __sharp?: string[] }
  ;(w.__sharp ??= []).push(`${Math.round(performance.now())} ${m}`)
}

export function sharpWhenPaused(
  video: HTMLVideoElement,
  hls: Hls,
  E: typeof Events,
  /** Auto, and nothing else busy with the picture. */
  auto: () => boolean,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let fetching: AbortController | null = null
  /** Being put in: the frame to draw again once its segment is here. */
  let redraw: { t: number; end: number } | null = null
  const tried = new Set<string>()

  const stop = () => {
    clearTimeout(timer)
    fetching?.abort()
    fetching = null
  }

  const still = () => video.paused && !video.seeking && !video.ended && video.readyState >= 2 && !!video.videoHeight && auto()
  const softer = (l: { width: number; height: number } | undefined) => !!l?.height && short(l.width, l.height) > short(video.videoWidth, video.videoHeight) * 1.05

  // Everything wanted while paused may have come from the low rung before the
  // connection was known: with nothing left to load, Auto stays there. So it's
  // moved on to the rung it would pick now; its playlist then brings us back.
  const moveUp = () => {
    const next = hls.nextAutoLevel
    say(`moveUp? next ${next} load ${hls.loadLevel} est ${Math.round(hls.bandwidthEstimate)} still ${still()}`)
    if (!still() || next <= hls.loadLevel || !softer(hls.levels[next])) return false
    hls.nextLoadLevel = next
    return true
  }

  const soft = () => {
    if (!still()) return null
    // The rung Auto is loading at now, if it's a better one than the picture's.
    const level = hls.loadLevel
    const l = hls.levels[level]
    if (!l?.details || !softer(l)) return null
    const t = video.currentTime
    const i = fragmentAt(l.details.fragments, t)
    const frag = i < 0 ? null : l.details.fragments[i]
    return frag && !tried.has(`${level}:${frag.sn}`) ? { level, frag, t } : null
  }

  const sharpen = async () => {
    if (moveUp()) return
    const s = soft()
    say(`sharpen soft ${s ? s.level + ':' + s.frag.sn : null} load ${hls.loadLevel} tried ${[...tried]}`)
    if (!s) return
    const ctl = new AbortController()
    fetching = ctl
    try {
      const r = await fetch(s.frag.url, { signal: ctl.signal })
      if (!r.ok) return
      await r.arrayBuffer()
    } catch {
      return
    }
    if (ctl.signal.aborted) return say('fetch aborted')
    fetching = null
    const now = soft()
    if (!now || now.level !== s.level || now.frag.sn !== s.frag.sn || now.t !== s.t) return check()
    tried.add(`${s.level}:${s.frag.sn}`)
    redraw = { t: s.t, end: s.frag.start + s.frag.duration }
    // The soft segment out; hls.js fills the gap at the rung it's on.
    say(`flush ${s.level}:${s.frag.sn}`)
    hls.trigger(E.BUFFER_FLUSHING, { startOffset: s.frag.start, endOffset: redraw.end, type: null })
  }

  const check = () => {
    stop()
    say(`check redraw ${!!redraw} still ${still()} paused ${video.paused} seeking ${video.seeking} rs ${video.readyState} vh ${video.videoHeight} load ${hls.loadLevel} next ${hls.nextAutoLevel} est ${Math.round(hls.bandwidthEstimate)}`)
    if (redraw || !still() || (!soft() && !softer(hls.levels[hls.nextAutoLevel]))) return
    timer = setTimeout(() => void sharpen(), STILL_MS)
  }

  const onBuffered = (_e?: unknown, d?: { frag?: { sn: unknown; level: number } }) => {
    say(`buffered ${d?.frag?.level}:${String(d?.frag?.sn)}`)
    if (!redraw) return check()
    const { t } = redraw
    const b = video.buffered
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) > t || t >= b.end(i)) continue
      redraw = null
      if (video.paused && !video.seeking && video.currentTime === t) {
        video.currentTime = t + (isWebKitOnly() ? REPRESENT_AFTER_WEBKIT : REPRESENT_AFTER)
      }
      return
    }
  }
  const moved = (e?: Event) => {
    say(`moved ${e?.type}`)
    stop()
    redraw = null
  }

  // The better rung's playlist, once asked for (moveUp).
  const onLevel = () => check()
  hls.on(E.FRAG_BUFFERED, onBuffered)
  hls.on(E.LEVEL_UPDATED, onLevel)
  video.addEventListener('seeking', moved)
  video.addEventListener('play', moved)
  video.addEventListener('seeked', check)
  video.addEventListener('pause', check)
  video.addEventListener('canplay', check)
  return () => {
    moved()
    hls.off(E.FRAG_BUFFERED, onBuffered)
    hls.off(E.LEVEL_UPDATED, onLevel)
    video.removeEventListener('seeking', moved)
    video.removeEventListener('play', moved)
    video.removeEventListener('seeked', check)
    video.removeEventListener('pause', check)
    video.removeEventListener('canplay', check)
  }
}
