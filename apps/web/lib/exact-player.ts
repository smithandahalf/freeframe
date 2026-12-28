/**
 * A shot played to its last frame needs hls.js (fork, #440): only there can what
 * comes after it be kept from the browser (lib/shot-fence). Safari's own player,
 * which a monitor opened by Music, ADR or Continuity starts on, has nothing to
 * take it out of. So its monitor offers to change over, once, for the first shot
 * played on purpose; going from tool to tool never does.
 */
type Change = (at: number) => Promise<boolean>
const ways = new WeakMap<HTMLVideoElement, Change>()

/** The monitor can change this element over, opening at a time, s. */
export function offerExact(video: HTMLVideoElement, change: Change): () => void {
  ways.set(video, change)
  return () => {
    if (ways.get(video) === change) ways.delete(video)
  }
}

/** Changes it over: null where there's nothing to change. */
export function toExact(video: HTMLVideoElement, at: number): Promise<boolean> | null {
  return video.dataset.engine === 'native' ? (ways.get(video)?.(at) ?? null) : null
}

/** On hls.js, with a picture; or not in time. */
export function onHls(video: HTMLVideoElement, ms = 8000): Promise<boolean> {
  return new Promise((done) => {
    const from = performance.now()
    const look = () => {
      if (video.dataset.engine === 'hlsjs' && video.readyState >= 2 && !video.seeking) return done(true)
      if (performance.now() - from > ms) return done(false)
      setTimeout(look, 15)
    }
    look()
  })
}
