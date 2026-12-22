'use client'

/**
 * A film's stream address for a player (fork), kept for as long as the player
 * is on that film.
 *
 * Every request for it returns a new address for the same film (a new token).
 * Players on one page share the answer, so when a quick look opened and asked,
 * the viewer behind it was handed the new address too, took it for another
 * film, and loaded the whole thing again. A connection coming back did the
 * same. So the first good address is held: a newer one is only taken for
 * another film or version, or once the held one is old enough that its token
 * (24 hours) is running out.
 *
 * The request itself is still made each time a player opens, as before, so
 * access is checked as often as it was.
 */
import * as React from 'react'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { API_URL } from '@/lib/auth-transport'

const GOOD_FOR_MS = 12 * 60 * 60 * 1000

/** When each address was given, to tell one that's running out. */
const givenAt = new Map<string, number>()

async function fetchStream(path: string): Promise<{ url: string }> {
  const answer = await api.get<{ url: string }>(path)
  if (answer?.url) {
    givenAt.set(answer.url, Date.now())
    if (givenAt.size > 200) givenAt.delete(givenAt.keys().next().value as string)
  }
  return answer
}

function stillGood(url: string): boolean {
  const at = givenAt.get(url)
  return at === undefined || Date.now() - at < GOOD_FOR_MS
}

export function streamPath(assetId: string, versionId: string | undefined | null): string {
  return versionId ? `/assets/${assetId}/stream?version_id=${versionId}` : `/assets/${assetId}/stream`
}

/** The address to play for `path` (streamPath), or null: none asked for, or not here yet. */
export function useAssetStream(path: string | null): string | null {
  const { data } = useSWR<{ url: string }>(path, fetchStream, { revalidateOnFocus: false, dedupingInterval: 30000 })
  const [held, setHeld] = React.useState<{ path: string; url: string } | null>(null)
  const next = path && data?.url ? data.url : null
  if (path && next && (held?.path !== path || (held.url !== next && !stillGood(held.url)))) setHeld({ path, url: next })
  const url = held && held.path === path ? held.url : null
  return url ? (url.startsWith('/') ? `${API_URL}${url}` : url) : null
}
