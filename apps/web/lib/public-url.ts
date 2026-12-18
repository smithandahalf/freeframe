/**
 * The address people outside reach this server at (fork): FRONTEND_URL, from
 * the server. Links made to send to someone (share, tracker, upload, invite
 * and chat links) use it, so a link made while on a Tailscale or local
 * address still opens for them. Falls back to this page's own address when
 * the server doesn't say.
 */
import { API_URL } from '@/lib/auth-transport'

const KEY = 'ff:public-origin'
let origin: string | null = null

function stored(): string | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(KEY)
  } catch {
    return null
  }
}

/** The origin to put in links meant for other people. */
export function publicOrigin(): string {
  if (typeof window === 'undefined') return ''
  return origin ?? stored() ?? window.location.origin
}

/** Asked once when the app opens (components/shared/public-origin). */
export async function loadPublicOrigin(): Promise<void> {
  try {
    const res = await fetch(`${API_URL}/instance/public-url`, { credentials: 'include' })
    if (!res.ok) return
    const body = (await res.json()) as { origin?: string | null }
    origin = body.origin || null
    try {
      if (origin) window.localStorage.setItem(KEY, origin)
      else window.localStorage.removeItem(KEY)
    } catch {
      /* private mode */
    }
  } catch {
    /* offline: the page's own address */
  }
}
