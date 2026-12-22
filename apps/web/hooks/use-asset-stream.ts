'use client'

/**
 * A film's stream address for a player (fork), kept for as long as the player
 * is on that film and the address works.
 *
 * Every request for it returns a new address for the same film. Players on one
 * page share the answer, so when a quick look opened and asked, the viewer
 * behind it was handed the new address too, took it for another film, and
 * loaded the whole thing again. A connection coming back did the same. So a
 * player holds the address it opened with, whatever answers come later.
 *
 * Addresses run out: an hour for a plain file, a day for a stream
 * (lib/stream-expiry). A player that's working is never reloaded for that. A
 * new address is taken only:
 *
 * - when the player has failed, and its address has run out or doesn't say
 *   how long it lasts (`useStreamRecovery`);
 * - when someone comes back to the page with it paused on an address that is
 *   known to have run out, so that pressing Play works;
 * - by a player opening: it doesn't start on a remembered answer that has run
 *   out, or doesn't say, while a new one is on its way.
 *
 * The request itself is still made each time a player opens, as before, so
 * access is checked as often as it was.
 */
import * as React from 'react'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { API_URL } from '@/lib/auth-transport'
import { expiresAt, stillGood } from '@/lib/stream-expiry'

type Answer = { url: string }
const fetchStream = (path: string) => api.get<Answer>(path)

/** Not asked for again on its own sooner than this: a new address that fails too isn't the address's fault. */
const RENEW_EVERY_MS = 60 * 1000

export function streamPath(assetId: string, versionId: string | undefined | null): string {
  return versionId ? `/assets/${assetId}/stream?version_id=${versionId}` : `/assets/${assetId}/stream`
}

interface Held {
  path: string
  url: string
  expires: number | null
}

/** An answer taken. One just given that reads as over means this computer's clock is wrong: then its expiry says nothing. */
function take(path: string, url: string): Held {
  const expires = expiresAt(url)
  return { path, url, expires: stillGood(expires) ? expires : null }
}

export interface AssetStream {
  /** The address to play, or null: none asked for, or not here yet. */
  url: string | null
  /** When it stops working (ms since 1970), or null: not known. */
  expires: number | null
  /** Ask for a new address and play that. False: not now, or no answer. */
  renew: () => Promise<boolean>
}

/** The address to play for `path` (streamPath); null asks for nothing. */
export function useAssetStream(path: string | null): AssetStream {
  const { data, mutate } = useSWR<Answer>(path, fetchStream, { revalidateOnFocus: false, dedupingInterval: 30000 })
  const [held, setHeld] = React.useState<Held | null>(null)
  const next = path && data?.url ? data.url : null
  // The answer another player left behind, if there was one as this one
  // opened. It will do if it's known to work; otherwise the server is asked,
  // and what's there after that is taken, whatever it says (or doesn't) of
  // its age.
  const [found, setFound] = React.useState<{ path: string | null; answer: Answer | undefined }>({ path, answer: data })
  if (found.path !== path) setFound({ path, answer: data })
  const leftBehind = !!data && found.path === path && data === found.answer
  const waiting = !!next && held?.path !== path && leftBehind && !stillGood(expiresAt(next))
  if (path && next && held?.path !== path && found.path === path && !waiting) setHeld(take(path, next))
  React.useEffect(() => {
    if (!waiting) return
    let gone = false
    const ask = async () => {
      await mutate().catch(() => undefined)
      if (!gone) setFound((f) => (f.path === path ? { path, answer: undefined } : f))
    }
    void ask()
    return () => {
      gone = true
    }
  }, [waiting, path, mutate])

  const asked = React.useRef<{ path: string; at: number } | null>(null)
  const renew = React.useCallback(async () => {
    if (!path) return false
    const now = Date.now()
    if (asked.current?.path === path && now - asked.current.at < RENEW_EVERY_MS) return false
    asked.current = { path, at: now }
    try {
      const answer = await mutate(fetchStream(path), { revalidate: false })
      if (!answer?.url) return false
      // On another film by now: that one keeps its own.
      setHeld((h) => (h && h.path !== path ? h : take(path, answer.url)))
      return true
    } catch {
      asked.current = null // no answer at all (offline): may ask again
      return false
    }
  }, [path, mutate])

  const mine = held && held.path === path ? held : null
  return {
    url: mine ? (mine.url.startsWith('/') ? `${API_URL}${mine.url}` : mine.url) : null,
    expires: mine?.expires ?? null,
    renew,
  }
}

/** Moves the player to a new address, then puts it back where it was, playing if it was. */
async function renewInPlace(renew: () => Promise<boolean>, v: HTMLVideoElement | null): Promise<void> {
  const at = v?.currentTime ?? 0
  const playing = !!v && !v.paused
  if (!(await renew()) || !v) return
  v.addEventListener(
    'canplay',
    () => {
      // Mostly it opens there itself (the remembered place).
      if (at > 0 && Math.abs(v.currentTime - at) > 0.5) v.currentTime = at
      if (playing) void v.play().catch(() => {})
    },
    { once: true },
  )
}

/**
 * Gets a player going again when its address has run out, at the same place.
 * `error`: the player's, from useVideoPlayer.
 */
export function useStreamRecovery(stream: AssetStream, videoRef: React.RefObject<HTMLVideoElement | null>, error: string | null): void {
  const { url, expires, renew } = stream

  React.useEffect(() => {
    if (!url || !error || stillGood(expires)) return
    const recover = () => void renewInPlace(renew, videoRef.current)
    recover()
    window.addEventListener('online', recover)
    return () => window.removeEventListener('online', recover)
  }, [url, error, expires, renew, videoRef])

  React.useEffect(() => {
    if (!url || expires === null) return
    const back = () => {
      if (document.visibilityState === 'hidden' || stillGood(expires)) return
      if (videoRef.current && !videoRef.current.paused) return
      void renewInPlace(renew, videoRef.current)
    }
    window.addEventListener('focus', back)
    document.addEventListener('visibilitychange', back)
    return () => {
      window.removeEventListener('focus', back)
      document.removeEventListener('visibilitychange', back)
    }
  }, [url, expires, renew, videoRef])
}
