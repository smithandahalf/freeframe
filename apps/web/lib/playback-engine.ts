import { isWebKitOnly } from '@/lib/hls-bandwidth'

/**
 * Which playback path the players use (fork, #386), per browser.
 *
 * - `current`: Safari's own HLS player wherever the engine is WebKit
 *   (Safari, the Review Mac app), and hls.js with the frame guard elsewhere.
 * - `previous`: the path before it, unchanged: hls.js everywhere except the
 *   quick look in WebKit. A temporary way back (Settings › Appearance), kept
 *   until the current path has been checked on the Mac Studio.
 */
export type PlaybackEngine = 'current' | 'previous'

const KEY = 'ff-playback-engine'

export function playbackEngine(): PlaybackEngine {
  try {
    return window.localStorage.getItem(KEY) === 'previous' ? 'previous' : 'current'
  } catch {
    return 'current'
  }
}

const CHANGED = 'ff-playback-engine-changed'

export function setPlaybackEngine(engine: PlaybackEngine): void {
  try {
    if (engine === 'previous') window.localStorage.setItem(KEY, 'previous')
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
  return engine === 'current' ? true : steady
}
