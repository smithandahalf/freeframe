/**
 * J/K/L on plain video elements (fork), for the tools' players: L plays
 * forward, faster with each press (1, 2, 4, 8×); J plays backwards the same
 * way (a video can't play backwards, so it steps back each frame); K stops.
 * Several videos move together (Picture changes).
 */
const RATES = [1, 2, 4, 8]
const next = (r: number) => RATES.find((x) => x > r) ?? RATES[RATES.length - 1]

/** The most one step back makes up for, s: after a wait for loading, or a
 *  page that was held up, it goes on from there rather than leaping. */
const LONGEST = 0.5
/** Further than this from where it was put, s: moved by hand. */
const MOVED = 0.1

type State = { dir: 0 | 1 | -1; rate: number; raf: number; last: number }
const states = new WeakMap<HTMLVideoElement[], State>()
let current: { videos: HTMLVideoElement[]; st: State } | null = null

function stop(st: State, videos: HTMLVideoElement[]) {
  cancelAnimationFrame(st.raf)
  st.dir = 0
  st.rate = 1
  for (const v of videos) {
    v.pause()
    v.playbackRate = 1
  }
}

export function shuttle(videos: HTMLVideoElement[], dir: 1 | -1 | 0) {
  if (!videos.length) return
  // One shuttle at a time: a new set of videos takes over.
  if (current && current.videos !== videos && (current.videos.length !== videos.length || current.videos.some((v, i) => v !== videos[i]))) {
    stop(current.st, current.videos)
    current = null
  }
  const st = current?.st ?? states.get(videos) ?? { dir: 0, rate: 1, raf: 0, last: 0 }
  current = { videos, st }
  if (dir === 0) return stop(st, videos)
  const rate = st.dir === dir ? next(st.rate) : 1
  cancelAnimationFrame(st.raf)
  st.dir = dir
  st.rate = rate
  if (dir === 1) {
    for (const v of videos) {
      v.playbackRate = rate
      void v.play().catch(() => {})
    }
    return
  }
  for (const v of videos) v.pause()
  st.last = performance.now()
  const sources = videos.map((v) => v.currentSrc)
  /** Where each was last put. */
  let put: number[] | null = null
  const tick = (now: number) => {
    // Something else has it now (played, moved by hand, another film, closed)
    // or nobody is looking: leave it where it is.
    const taken = videos.some((v, i) => !v.paused || !v.isConnected || v.currentSrc !== sources[i] || !!v.error || (put && Math.abs(v.currentTime - put[i]) > MOVED))
    if (taken || document.hidden) {
      st.dir = 0
      st.rate = 1
      return
    }
    // A step still under way: wait for it, all of them together, and make up
    // the time with the next. (It isn't the start of the film: taken for that,
    // J went back a frame and stopped.)
    if (!videos.some((v) => v.seeking)) {
      const dt = Math.min(LONGEST, Math.max(0, (now - st.last) / 1000))
      st.last = now
      if (dt > 0) {
        put = videos.map((v) => Math.max(0, v.currentTime - dt * st.rate))
        videos.forEach((v, i) => {
          if (v.currentTime > 0) v.currentTime = put![i]
        })
        if (put.every((t) => t === 0)) return stop(st, videos)
      }
    }
    st.raf = requestAnimationFrame(tick)
  }
  st.raf = requestAnimationFrame(tick)
}

/** Stop any shuttle (K, Space, a click on the bar). */
export function stopShuttle() {
  if (current) stop(current.st, current.videos)
  current = null
}
