import { expiresAt, stillGood } from './stream-expiry'

// Only reuse the most recent native monitor's master for the same signed URL.
// This never caches media segments or replaces the asset access check.
let recent: { url: string; text: string; until: number } | undefined

export function rememberMonitorMaster(url: string, text: string) {
  const expires = expiresAt(url)
  if (!stillGood(expires) || !text.includes('#EXT-X-STREAM-INF:')) return
  recent = { url, text, until: Math.min(expires!, Date.now() + 30000) }
}

export function monitorMaster(url: string) {
  if (!recent || Date.now() >= recent.until || !stillGood(expiresAt(url))) return
  if (new URL(url, window.location.href).href === recent.url) return recent.text
}
