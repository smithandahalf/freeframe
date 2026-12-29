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
import { lease, playbackFailure, protectedStream, usePlaybackRenewal } from '@/lib/playback-lease'
import { api } from '@/lib/api'
import { API_URL } from '@/lib/auth-transport'
import { expiresAt, stillGood } from '@/lib/stream-expiry'

type Answer = { url: string }
const fetchStream = (path: string) => {
  const match = protectedStream(path)
  return match ? lease(match[1], match[2]) : api.get<Answer>(path)
}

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
  openingError?: string
  retryOpening?: () => void
  /**
   * Ask for a new address and play that. Gives it back; null when there's
   * none (not now, no answer), or when the player has moved to another film
   * or version since: that one is left alone. `before` runs just before the
   * change, with the old stream still on the player.
   */
  renew: (before?: () => void) => Promise<string | null>
}

const playable = (url: string) => (url.startsWith('/') ? `${API_URL}${url}` : url)

/** The address to play for `path` (streamPath); null asks for nothing. */
export function useAssetStream(path: string | null): AssetStream {
  const { data, mutate, error } = useSWR<Answer>(path && protectedStream(path) ? [path, "protected"] : path, () => fetchStream(path!), { revalidateOnFocus: false, dedupingInterval: 30000 })
  const [held, setHeld] = React.useState<Held | null>(null)
  // A lease can fail before there is a decoder to receive playbackRenewed.
  usePlaybackRenewal(path, url => {
    if (path && held?.path !== path) setHeld(take(path, url))
  })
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

  // Counts the films and versions this player has been on (and its end), so
  // an answer that comes after it has moved on is known for what it is, even
  // when it has come back to the same film.
  const visit = React.useRef(0)
  React.useEffect(
    () => () => {
      visit.current++
    },
    [path],
  )
  const asked = React.useRef<{ path: string; at: number } | null>(null)
  const renew = React.useCallback(
    async (before?: () => void) => {
      if (!path) return null
      const now = Date.now()
      if (asked.current?.path === path && now - asked.current.at < RENEW_EVERY_MS) return null
      asked.current = { path, at: now }
      const started = visit.current
      try {
        const answer = await mutate(fetchStream(path), { revalidate: false })
        if (!answer?.url || visit.current !== started) return null
        before?.()
        setHeld(take(path, answer.url))
        return playable(answer.url)
      } catch {
        if (visit.current === started) asked.current = null // no answer at all (offline): may ask again
        return null
      }
    },
    [path, mutate],
  )

  const mine = held && held.path === path ? held : null
  return {
    openingError: !mine && path && error ? playbackFailure(error) : undefined,
    retryOpening: () => { void mutate().catch(() => undefined) },
    url: mine ? playable(mine.url) : null,
    expires: mine?.expires ?? null,
    renew,
  }
}

/** Where a player was, to be put back there on its new address, and only on that. */
interface Place {
  url: string
  at: number
  playing: boolean
}

/**
 * Gets a player going again when its address has run out, on the very frame
 * it was on, and playing if it was. `error`: the player's, from useVideoPlayer.
 */
export function useStreamRecovery(stream: AssetStream, videoRef: React.RefObject<HTMLVideoElement | null>, error: string | null): void {
  const { url, expires, renew } = stream
  const [place, setPlace] = React.useState<Place | null>(null)
  const spent = React.useRef<Place | null>(null)

  const recover = React.useCallback(async () => {
    let at = 0
    let playing = false
    // Read as the address changes, not when it was asked for: it may have
    // been scrubbed while the answer was on its way.
    const to = await renew(() => {
      at = videoRef.current?.currentTime ?? 0
      playing = !!videoRef.current && !videoRef.current.paused
    })
    // An unchanged URL leaves the same player attached. hls.js may be
    // replacing its MediaSource, whose clock temporarily reads zero.
    // Do not override its own recovery with that transient position.
    if (to && to !== url) setPlace({ url: to, at, playing })
  }, [renew, url, videoRef])

  // Put back once the new address can play. The wait belongs to that address:
  // it ends with it, so another film or version loaded since is never moved.
  React.useEffect(() => {
    if (!place || spent.current === place) return
    const v = videoRef.current
    if (!v || url !== place.url) {
      spent.current = place
      return
    }
    const ready = () => {
      spent.current = place
      // The same time, so the same frame. It has mostly opened on the
      // remembered frame by itself; any difference at all is put right.
      if (Math.abs(v.currentTime - place.at) > 1e-6) v.currentTime = place.at
      if (place.playing) void v.play().catch(() => {})
    }
    v.addEventListener('canplay', ready, { once: true })
    return () => {
      spent.current = place
      v.removeEventListener('canplay', ready)
    }
  }, [place, url, videoRef])

  React.useEffect(() => {
    if (!url || !error || stillGood(expires)) return
    const again = () => void recover()
    again()
    window.addEventListener('online', again)
    return () => window.removeEventListener('online', again)
  }, [url, error, expires, recover])

  React.useEffect(() => {
    if (!url || expires === null) return
    const back = () => {
      if (document.visibilityState === 'hidden' || stillGood(expires)) return
      if (videoRef.current && !videoRef.current.paused) return
      void recover()
    }
    window.addEventListener('focus', back)
    document.addEventListener('visibilitychange', back)
    return () => {
      window.removeEventListener('focus', back)
      document.removeEventListener('visibilitychange', back)
    }
  }, [url, expires, recover, videoRef])
}
