/**
 * The way back from an editorial workspace to Review (fork): where it was
 * opened from (asset, version, panel, as a Review address), kept for this
 * browser tab. The workspace's Back to Review uses it; opening a workspace
 * any other way (from the project) finds none for its asset, or a stale
 * one it ignores.
 */
import { workspaceEnabled } from '@/lib/workspace-mode'
import type { ReturnContext } from '@/lib/review-tools'

function returnKey() {
  return (process.env.NEXT_PUBLIC_BASE_PATH || '') + 'ff-review-return'
}

/** The asset and version Review was on (all the workspace tabs need to
 *  offer what Tools offered, and nothing else), and how to get back. */
export interface ReviewReturn extends ReturnContext {
  /** The Review address to go back to. */
  href: string
  at: number
  /** The tab's history length when Review opened the workspace: one more
   *  than that, and the entry before is Review's own, so Back to Review is
   *  the browser's Back (no new entry, no loop). */
  len: number
}

export function rememberReturn(r: ReturnContext & { href: string }): void {
  try {
    window.sessionStorage.setItem(returnKey(), JSON.stringify({ ...r, at: Date.now(), len: window.history.length }))
  } catch {
    // No storage (private mode): Back to Review falls back to the address.
  }
}

/** The way back for this asset, if Review opened its workspace. */
export function readReturn(assetId: string): ReviewReturn | null {
  try {
    const raw = window.sessionStorage.getItem(returnKey())
    const r = raw ? (JSON.parse(raw) as ReviewReturn) : null
    return r && r.assetId === assetId && typeof r.href === 'string' && r.href.startsWith('/') ? r : null
  } catch {
    return null
  }
}

export function clearReturn(): void {
  try {
    window.sessionStorage.removeItem(returnKey())
  } catch {
    // Nothing to clear.
  }
}

/** Going back: the browser's Back when Review is the entry just before,
 *  otherwise (a reload into a new tab, other pages since) Review's address
 *  in place of this one. */
export function backIsHistory(r: ReviewReturn, historyLength: number): boolean {
  // The preview and the production app share an origin. A history count
  // cannot tell which app owns the previous entry, especially in a webview.
  return !workspaceEnabled() && historyLength === r.len + 1
}
