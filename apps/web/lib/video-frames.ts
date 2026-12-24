import { isWebKitOnly } from '@/lib/hls-bandwidth'

/**
 * requestVideoFrameCallback, shared by everything on a page that follows one
 * video's presented frames (fork, #391): one request at a time on the
 * element, handed to everyone waiting.
 *
 * Why not each their own. In WebKit (Safari, the Mac app) the element is
 * told of new frames by a signal that fires once and is set again only when
 * a request is made while none is waiting. A request made before the film
 * has any picture can use that signal up without being answered; it stays
 * waiting, so the signal is never set again, and every later request, from
 * anyone, gets nothing: no frame is reported however long it plays.
 *
 * So in WebKit the one request is taken back and made afresh (which sets the
 * signal again, as nothing else is waiting) at the points where it can have
 * been lost: the first picture, a seek done, playback starting, and when the time
 * has moved on for a quarter of a second with no frame reported.
 */

export type FrameCb = (now: number, meta: { mediaTime: number; expectedDisplayTime?: number }) => void
type VF = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: FrameCb) => number
  cancelVideoFrameCallback?: (handle: number) => void
}

interface Bus {
  waiting: Map<number, FrameCb>
  /** Being handed out now. */
  serving: Map<number, FrameCb> | null
  raw: number | null
  turn: number
  nextId: number
  /** When it last heard, or last asked. */
  since: number
  reported: number
  revived: number
}

const buses = new WeakMap<HTMLVideoElement, Bus>()
const QUIET_MS = 250

export function canFollowFrames(video: HTMLVideoElement): boolean {
  return typeof (video as VF).requestVideoFrameCallback === 'function'
}

function drop(v: VF, bus: Bus) {
  if (bus.raw !== null) v.cancelVideoFrameCallback?.(bus.raw)
  bus.raw = null
}

function ask(v: VF, bus: Bus) {
  if (bus.raw !== null || bus.waiting.size === 0) return
  bus.since = performance.now()
  const turn = ++bus.turn
  bus.raw = v.requestVideoFrameCallback!((now, meta) => {
    if (turn !== bus.turn || bus.raw === null) return // taken back
    bus.raw = null
    bus.since = performance.now()
    bus.reported++
    const due = bus.waiting
    bus.waiting = new Map()
    bus.serving = due
    // Taken out one by one, so one cancelled by another's callback isn't called.
    for (const [id, cb] of due) {
      due.delete(id)
      cb(now, meta)
    }
    bus.serving = null
  })
}

function busOf(video: HTMLVideoElement): Bus {
  let bus = buses.get(video)
  if (bus) return bus
  const b: Bus = { waiting: new Map(), serving: null, raw: null, turn: 0, nextId: 1, since: 0, reported: 0, revived: 0 }
  bus = b
  buses.set(video, b)
  if (isWebKitOnly()) {
    const v = video as VF
    const afresh = () => {
      drop(v, b)
      ask(v, b)
    }
    // They live as long as the element does, and do nothing with no one waiting.
    v.addEventListener('loadeddata', afresh)
    v.addEventListener('seeked', afresh)
    v.addEventListener('playing', afresh)
    v.addEventListener('timeupdate', () => {
      if (v.paused || v.seeking || b.waiting.size === 0 || performance.now() - b.since < QUIET_MS) return
      b.revived++
      afresh()
    })
  }
  return b
}

/** As `video.requestVideoFrameCallback`; the handle is for `cancelFrame`. */
export function requestFrame(video: HTMLVideoElement, cb: FrameCb): number {
  const bus = busOf(video)
  const id = bus.nextId++
  bus.waiting.set(id, cb)
  ask(video as VF, bus)
  return id
}

export function cancelFrame(video: HTMLVideoElement, id: number): void {
  const bus = buses.get(video)
  if (!bus || bus.serving?.delete(id) || !bus.waiting.delete(id)) return
  if (bus.waiting.size === 0) drop(video as VF, bus)
}

/** For the preview's diagnostics: frames reported, and requests that had gone quiet and were made afresh. */
export function frameReports(video: HTMLVideoElement): { reported: number; revived: number } {
  const b = buses.get(video)
  return { reported: b?.reported ?? 0, revived: b?.revived ?? 0 }
}
