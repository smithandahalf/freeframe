/**
 * The Review Mac app keeps the computer awake while this window has uploads
 * to send (fork). The page says when it has some; the app holds a macOS
 * activity assertion (the system stays awake, the displays still sleep) and
 * keeps this page scheduled while its window is hidden, minimized or
 * covered, and lets both go when the page says it's done, or when the page
 * stops saying anything.
 *
 * Only in a Mac app new enough to understand it (`window.__reviewApp >= 4`).
 * In a browser, and in older app builds, nothing here does anything, and the
 * browser's screen wake lock is used as before.
 */

type Bridge = { postMessage: (m: unknown) => void }

function bridge(): Bridge | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { __reviewApp?: number; webkit?: { messageHandlers?: { freeframe?: Bridge } } }
  if (!w.__reviewApp || w.__reviewApp < 4) return null
  return w.webkit?.messageHandlers?.freeframe ?? null
}

/** The Mac app keeps the computer awake for uploads itself. */
export function nativeKeepsAwake(): boolean {
  return bridge() !== null
}

/** While uploads are active, the page says so this often (the app's watchdog lets go after silence). */
export const KEEPALIVE_MS = 60_000

let wanted = false
let keepalive: ReturnType<typeof setInterval> | null = null

function post(active: boolean, why: string) {
  try {
    bridge()?.postMessage({ kind: 'uploads', active, why })
  } catch {
    // The app went away: nothing to keep awake.
  }
}

/**
 * Says whether uploads are active. Cheap to call on every store write: it
 * only posts when the answer changes (and a keepalive while active).
 */
export function setUploadsActive(active: boolean): void {
  if (!bridge()) return
  if (active === wanted) return
  wanted = active
  post(active, 'change')
  if (active) {
    keepalive = setInterval(() => post(true, 'keepalive'), KEEPALIVE_MS)
  } else if (keepalive !== null) {
    clearInterval(keepalive)
    keepalive = null
  }
}

/** For tests. */
export function __resetNativeUploads(): void {
  wanted = false
  if (keepalive !== null) clearInterval(keepalive)
  keepalive = null
}
