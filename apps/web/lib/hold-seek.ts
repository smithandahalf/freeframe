/**
 * The picture stays until the frame asked for can be shown (fork).
 *
 * A paused seek to the last frame or two of a segment that isn't loaded,
 * while the one after it is, is finished by the engine on that next
 * segment's first frame (Safari's takes data starting up to a twelfth of a
 * second later). lib/frame-guard put it right once the segment came, but for
 * the 40-130 ms until then a frame nobody asked for was on screen, and a shot
 * starting there went 96, 95, 96, 97.
 *
 * So such a seek isn't given to the engine until its segment is in. To
 * everything else it is a seek under way, like any to a place not loaded:
 * `currentTime` is the time asked for, `seeking` is true and `seeking` is
 * fired, which is also what has hls.js load the segment. Then the engine is
 * asked, has the frame, and shows it. The picture before stays meanwhile.
 *
 * - Nothing is timed: it goes as the segment is buffered.
 * - The latest seek wins: a newer one replaces it, or goes straight through.
 * - play() meanwhile waits for the frame, so picture and sound start together
 *   from it; pause() takes that back.
 * - Only for a segment that isn't in. What the browser says is playable starts
 *   where a segment has both picture and sound, and its sound can start a
 *   packet after its picture: its first frame then looks missing, with nothing
 *   left to load. So the segments that came are asked (`loaded`).
 * - Only paused. A seek made while playing carries on from what's there.
 */

/** The next segment starts at most this much after the time asked for: more
 *  than any engine reaches for. Further off, the engine waits by itself. */
const REACH = 0.5
/** A range ending at most this much before the time: a hole in the stream
 *  (sound a little shorter than picture), not a segment to be loaded. */
const HOLE = 0.1
/** Only against a segment that never comes (hls.js gave up on it): the engine
 *  is then asked anyway, as it always was. */
const GIVE_UP_MS = 8000

export function showsNextSegment(buffered: TimeRanges, t: number): boolean {
  let next = false
  for (let i = 0; i < buffered.length; i++) {
    const start = buffered.start(i)
    const end = buffered.end(i)
    if (start <= t && t < end + HOLE) return false
    if (start > t && start - t <= REACH) next = true
  }
  return next
}

/** The accessor in force on the element: its own (lib/keep-seeks) or the page's. */
function accessor(video: HTMLVideoElement, name: string): PropertyDescriptor | undefined {
  for (let o: object | null = video; o; o = Object.getPrototypeOf(o)) {
    const d = Object.getOwnPropertyDescriptor(o, name)
    if (d) return d
  }
  return undefined
}

export function holdSeeks(
  video: HTMLVideoElement,
  /** Subscribe to "more media was buffered"; returns an unsubscribe. */
  onBuffered: (fn: () => void) => () => void,
  /** The segment holding this time has been loaded. */
  loaded: (t: number) => boolean,
  /** Have the segment loaded now rather than at the loader's next look. */
  loadNow?: () => void,
): () => void {
  const time = accessor(video, 'currentTime')
  const seeking = accessor(video, 'seeking')
  if (!time?.get || !time.set || !seeking?.get || typeof video.play !== 'function') return () => {}
  const names = ['currentTime', 'seeking', 'play', 'pause'] as const
  const before = names.map((n) => Object.getOwnPropertyDescriptor(video, n))
  const play = video.play
  const pause = video.pause
  const ask = (t: number) => time.set!.call(video, t)
  const waits = (t: number) => showsNextSegment(video.buffered, t) && !loaded(t)

  let held: number | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let wanted: { yes: (p: Promise<void>) => void; no: (e: unknown) => void }[] = []

  const drop = () => {
    held = null
    clearTimeout(timer)
  }
  const refuse = () => {
    const w = wanted
    wanted = []
    for (const p of w) p.no(new DOMException('The play() request was interrupted by a call to pause().', 'AbortError'))
  }
  // Asked to play meanwhile: once the seek has landed. Started with it, Chrome
  // was past the frame before it had drawn it.
  const playOn = () => {
    const w = wanted
    wanted = []
    if (!w.length) return
    const p = play.call(video)
    for (const x of w) x.yes(p)
  }
  const there = () => {
    if (video.seeking) return
    video.removeEventListener('seeked', there)
    playOn()
  }
  const playOnceThere = () => {
    if (wanted.length) video.addEventListener('seeked', there)
  }
  const go = () => {
    if (held === null) return
    const t = held
    drop()
    ask(t)
    playOnceThere()
  }
  const check = () => {
    if (held !== null && !waits(held)) go()
  }

  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    enumerable: true,
    get: () => (held === null ? time.get!.call(video) : held),
    set(t: number) {
      const v = Number(t)
      if (video.paused && video.readyState >= 1 && Number.isFinite(v) && waits(v)) {
        const again = held === v
        drop()
        held = v
        timer = setTimeout(go, GIVE_UP_MS)
        // As the engine does: told of once the caller is done.
        if (!again) {
          queueMicrotask(() => {
            if (held !== v) return
            video.dispatchEvent(new Event('seeking'))
            loadNow?.()
          })
        }
        return
      }
      drop()
      ask(t)
      playOnceThere()
    },
  })
  Object.defineProperty(video, 'seeking', {
    configurable: true,
    enumerable: true,
    get: () => held !== null || seeking.get!.call(video),
  })
  Object.defineProperty(video, 'play', {
    configurable: true,
    writable: true,
    value: () => (held === null ? play.call(video) : new Promise<void>((yes, no) => wanted.push({ yes, no }))),
  })
  Object.defineProperty(video, 'pause', {
    configurable: true,
    writable: true,
    value: () => {
      refuse()
      pause.call(video)
    },
  })

  // The stream was taken off the element: nothing to wait for.
  const forget = () => {
    drop()
    refuse()
  }
  video.addEventListener('emptied', forget)
  const unsubscribe = onBuffered(check)
  return () => {
    forget()
    unsubscribe()
    video.removeEventListener('emptied', forget)
    video.removeEventListener('seeked', there)
    names.forEach((n, i) => {
      delete (video as unknown as Record<string, unknown>)[n]
      if (before[i]) Object.defineProperty(video, n, before[i]!)
    })
  }
}
