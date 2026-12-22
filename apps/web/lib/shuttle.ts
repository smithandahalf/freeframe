/**
 * J/K/L on plain video elements (fork), for the tools' players: L plays
 * forward, faster with each press (1, 2, 4, 8×); J plays backwards the same
 * way (a video can't play backwards, so it steps back each frame); K stops.
 * Several videos move together (Picture changes).
 */
import { pausePicture, playPicture } from '@/lib/pause-picture'

const RATES = [1, 2, 4, 8]
const next = (r: number) => RATES.find((x) => x > r) ?? RATES[RATES.length - 1]

type State = { dir: 0 | 1 | -1; rate: number; raf: number; last: number }
const states = new WeakMap<HTMLVideoElement[], State>()
let current: { videos: HTMLVideoElement[]; st: State } | null = null

function stop(st: State, videos: HTMLVideoElement[]) {
  cancelAnimationFrame(st.raf)
  st.dir = 0
  st.rate = 1
  for (const v of videos) {
    // On the frame showing (lib/pause-picture); the speed goes back once paused.
    pausePicture(v, () => {
      v.playbackRate = 1
    })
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
      void playPicture(v).catch(() => {})
    }
    return
  }
  for (const v of videos) v.pause()
  st.last = performance.now()
  const tick = (now: number) => {
    const dt = (now - st.last) / 1000
    st.last = now
    let atStart = true
    for (const v of videos) {
      if (v.seeking) continue
      v.currentTime = Math.max(0, v.currentTime - dt * st.rate)
      if (v.currentTime > 0) atStart = false
    }
    if (atStart) return stop(st, videos)
    st.raf = requestAnimationFrame(tick)
  }
  st.raf = requestAnimationFrame(tick)
}

/** Stop any shuttle (K, Space, a click on the bar). */
export function stopShuttle() {
  if (current) stop(current.st, current.videos)
  current = null
}
