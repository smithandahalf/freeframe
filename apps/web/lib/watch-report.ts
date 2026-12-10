'use client'

import * as React from 'react'
import { api } from '@/lib/api'
import { readGuestIdentity, shareRequest } from '@/lib/share-request'

/** How often the player says where it is while playing. */
const EVERY_MS = 15_000

/** The id this browser keeps for itself on share links, so someone who never
 * gives a name is still one person in "Seen by", not one per visit. */
function browserViewerId(): string | null {
  try {
    let id = localStorage.getItem('ff_viewer_id')
    if (!id) {
      id = (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^A-Za-z0-9_-]/g, '')
      localStorage.setItem('ff_viewer_id', id)
    }
    return id
  } catch {
    return null
  }
}

interface WatchReportOptions {
  assetId: string
  versionId: string | null | undefined
  isPlaying: boolean
  currentTime: number
  duration: number
  shareToken?: string
  shareSession?: string | null
}

/**
 * "Seen by": tell the server how far this person has got. Once playback
 * starts, every 15 seconds while it plays, and when it pauses or the player
 * goes away. Best effort: a report that fails is simply skipped.
 */
export function useWatchReport({ assetId, versionId, isPlaying, currentTime, duration, shareToken, shareSession }: WatchReportOptions) {
  const timeRef = React.useRef(currentTime)
  const durationRef = React.useRef(duration)
  const sentRef = React.useRef<number | null>(null)
  React.useEffect(() => {
    timeRef.current = currentTime
    durationRef.current = duration
  })

  const send = React.useCallback(() => {
    if (!versionId) return
    const position = timeRef.current
    const dur = durationRef.current
    if (!Number.isFinite(position)) return
    // Nothing new since the last report.
    if (sentRef.current !== null && Math.abs(position - sentRef.current) < 1) return
    sentRef.current = position
    const report = {
      version_id: versionId,
      position: Math.max(0, position),
      duration: Number.isFinite(dur) && dur > 0 ? dur : null,
    }
    try {
      if (shareToken) {
        shareRequest(shareToken, '/views', {
          method: 'POST',
          shareSession,
          guest: readGuestIdentity(),
          body: { ...report, asset_id: assetId, viewer_id: browserViewerId() },
        }).catch(() => {})
      } else {
        api.post(`/assets/${assetId}/views`, report).catch(() => {})
      }
    } catch {
      // Best effort: a report that can't be sent is skipped.
    }
  }, [assetId, versionId, shareToken, shareSession])

  // A new version is a new viewing.
  React.useEffect(() => {
    sentRef.current = null
  }, [versionId])

  React.useEffect(() => {
    if (!isPlaying) return
    send()
    const timer = setInterval(send, EVERY_MS)
    return () => {
      clearInterval(timer)
      send() // paused, ended, or the player went away
    }
  }, [isPlaying, send])
}
