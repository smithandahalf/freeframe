import { isWebKitOnly } from '@/lib/hls-bandwidth'

/**
 * Which playback path the players use (fork, #386), per browser.
 *
 * - `current`: hls.js with the frame guard, everywhere. Only the quick look
 *   plays in Safari's own HLS player where the engine is WebKit (Safari, the
 *   Review Mac app): checked on the Mac Studio, it opens and stops on the
 *   right frames there, and the audio meters need hls.js in the main players.
 * - `previous`: the same without the guard, as before #389. A way back.
 * - `safari`: Safari's own HLS player for every player in WebKit; elsewhere
 *   the same as `current`. Kept to compare with.
 */
export type PlaybackEngine = 'current' | 'previous' | 'safari'

const KEY = 'ff-playback-engine'

export function playbackEngine(): PlaybackEngine {
  try {
    const kept = window.localStorage.getItem(KEY)
    return kept === 'previous' || kept === 'safari' ? kept : 'current'
  } catch {
    return 'current'
  }
}

const CHANGED = 'ff-playback-engine-changed'

export function setPlaybackEngine(engine: PlaybackEngine): void {
  try {
    if (engine !== 'current') window.localStorage.setItem(KEY, engine)
    else window.localStorage.removeItem(KEY)
  } catch {
    // Storage blocked: stays on the current path.
  }
  window.dispatchEvent(new Event(CHANGED))
}

/** For useSyncExternalStore: told when the choice changes (here or in another tab). */
export function subscribePlaybackEngine(fn: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) fn()
  }
  window.addEventListener(CHANGED, fn)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGED, fn)
    window.removeEventListener('storage', onStorage)
  }
}

/**
 * Whether a stream plays through the browser's own HLS player rather than
 * hls.js. Only WebKit's: Chrome has begun to answer `canPlayType` for HLS
 * too, and there hls.js stays.
 */
export function usesNativeHls(video: HTMLVideoElement, steady: boolean, engine: PlaybackEngine = playbackEngine()): boolean {
  if (!isWebKitOnly() || !video.canPlayType('application/vnd.apple.mpegurl')) return false
  return engine === 'safari' || steady
}
