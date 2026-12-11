'use client'

/**
 * The watch-together channel (fork): an EventSource on /watch/<asset>/stream
 * that reconnects with a fresh token, and a fire-and-forget sender. Kept apart
 * from the player UI so the sync logic in watch-together.tsx reads as rules.
 */
import { ensureAccessToken, getAccessToken, refreshAccessToken } from '@/lib/auth'
import { usesRefreshCookie } from '@/lib/auth-transport'
import { api } from '@/lib/api'
import { isExpiringSoon } from '@/hooks/use-sse'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'
const BACKOFF = [1000, 2000, 4000, 8000, 15000]
const TOKEN_REASONS = new Set(['token_expired', 'token_revoked'])

export type SignalKind = 'hello' | 'bye' | 'state' | 'cursor' | 'draw'

export interface WatchSignal {
  kind: SignalKind
  session: string
  user_id: string
  name: string
  color: string | null
  data: Record<string, unknown>
  ts: number
}

/** A share link the viewer is on (fork): they join through it, signed in or not. */
export interface WatchShare {
  token: string
  session?: string | null
}

/** Opens the stream; returns a function that closes it for good. */
export function openWatchStream(
  assetId: string,
  onSignal: (s: WatchSignal) => void,
  onConnected: (connected: boolean) => void,
  share?: WatchShare | null,
): () => void {
  let es: EventSource | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let tries = 0
  let closed = false
  let rejected: string | null = null

  const retry = () => {
    if (closed) return
    timer = setTimeout(connect, BACKOFF[Math.min(tries++, BACKOFF.length - 1)])
  }

  async function connect() {
    if (closed) return
    if (share) {
      const url = new URL(`${API_URL}/watch/${assetId}/stream`, window.location.origin)
      url.searchParams.set('share', share.token)
      if (share.session) url.searchParams.set('share_session', share.session)
      es = new EventSource(url.toString())
      attach(null)
      return
    }
    const cookie = usesRefreshCookie()
    let token = getAccessToken()
    if (cookie && !token) token = await ensureAccessToken()
    if (token && (token === rejected || isExpiringSoon(token))) token = await refreshAccessToken()
    if (closed) return
    if (!token) return retry()
    const url = new URL(`${API_URL}/watch/${assetId}/stream`, window.location.origin)
    url.searchParams.set('token', token)
    es = new EventSource(url.toString())
    attach(token)
  }

  function attach(used: string | null) {
    if (!es) return
    es.onopen = () => {
      tries = 0
      onConnected(true)
    }
    es.onerror = () => {
      onConnected(false)
      es?.close()
      es = null
      retry()
    }
    es.addEventListener('revoked', (e: MessageEvent) => {
      let reason = ''
      try {
        reason = (JSON.parse(e.data) as { reason?: string }).reason ?? ''
      } catch {
        /* treated as access revoked */
      }
      onConnected(false)
      es?.close()
      es = null
      if (used && TOKEN_REASONS.has(reason)) {
        rejected = used
        retry()
      } else {
        closed = true
      }
    })
    es.addEventListener('watch', (e: MessageEvent) => {
      try {
        onSignal(JSON.parse(e.data) as WatchSignal)
      } catch {
        /* ignore malformed */
      }
    })
  }

  void connect()
  return () => {
    closed = true
    if (timer) clearTimeout(timer)
    es?.close()
    onConnected(false)
  }
}

export function sendWatchSignal(
  assetId: string,
  session: string,
  kind: SignalKind,
  data: Record<string, unknown> = {},
  share?: WatchShare | null,
  guestName?: string | null,
): void {
  if (!share) {
    api.post(`/watch/${assetId}/signal`, { kind, session, data }).catch(() => {})
    return
  }
  // Through the link: the bearer when signed in, else the guest's name.
  const url = new URL(`${API_URL}/watch/${assetId}/signal`, window.location.origin)
  url.searchParams.set('share', share.token)
  if (share.session) url.searchParams.set('share_session', share.session)
  const bearer = getAccessToken()
  fetch(url.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify({ kind, session, data, guest_name: bearer ? null : guestName ?? null }),
    keepalive: kind === 'bye',
  }).catch(() => {})
}

/** Where the picture actually is inside an object-contain <video>, in page
 *  coordinates, so pointers and drawings line up on every screen size. */
export function pictureRect(video: HTMLVideoElement): DOMRect {
  const box = video.getBoundingClientRect()
  const vw = video.videoWidth
  const vh = video.videoHeight
  if (!vw || !vh || !box.width || !box.height) return box
  const scale = Math.min(box.width / vw, box.height / vh)
  const w = vw * scale
  const h = vh * scale
  return new DOMRect(box.left + (box.width - w) / 2, box.top + (box.height - h) / 2, w, h)
}

const PALETTE = ['#f97316', '#22c55e', '#3b82f6', '#e11d48', '#a855f7', '#eab308', '#14b8a6', '#ec4899']

export function colorFor(id: string, preferred?: string | null): string {
  if (preferred && /^#[0-9a-f]{6}$/i.test(preferred)) return preferred
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return PALETTE[h % PALETTE.length]
}
