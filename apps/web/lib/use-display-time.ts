'use client'

import * as React from 'react'
import { api } from '@/lib/api'
import { shareRequest } from '@/lib/share-request'
import { versionFps, formatFrames, formatSourceTimecode, formatTime, parseTimecode, type TimecodeBase } from '@/lib/utils'
import { useReviewStore } from '@/stores/review-store'
import { FALLBACK_FPS } from '@/lib/frame-rate'
import type { SourceBase } from '@/lib/record-clock'

/**
 * Loads the version's own start timecode (read from the master's tags by the
 * API) into the review store, so times show as the editor's timeline does:
 * a cut starting at 01:00:00:00 reads 01:04:12:08, not 00:04:12:08. Until it
 * arrives, and for a file with none, times count from zero at the file's
 * real frame rate. Call once where the player is.
 */
export function useSourceTimecode(
  assetId: string | undefined,
  versionId: string | undefined,
  enabled = true,
  /** On a share link: read it through the link instead. */
  share?: { token: string; session?: string | null } | null,
) {
  const setTcBase = useReviewStore((s) => s.setTcBase)
  const shareToken = share?.token ?? null
  const shareSession = share?.session ?? null
  React.useEffect(() => {
    setTcBase(null)
    if (!enabled || !assetId || !versionId) return
    let live = true
    type Answer = { start_tc: string | null; fps: number | null; drop_frame: boolean; sync_offset?: number }
    const ask = shareToken
      ? shareRequest<Answer>(shareToken, `/timecode/${assetId}?version_id=${encodeURIComponent(versionId)}`, {
          method: 'GET',
          shareSession,
        })
      : api.get<Answer>(`/assets/${assetId}/versions/${versionId}/timecode`)
    ask
      .then((res) => {
        if (!live || !res) return
        const fps = res.fps && res.fps > 0 && res.fps <= 240 ? res.fps : null
        if (!fps) return
        const parsed = res.start_tc ? parseTimecode(res.start_tc, fps) : null
        setTcBase({ fps, startFrames: parsed?.frames ?? 0, dropFrame: parsed?.dropFrame ?? false, hasStart: !!parsed, sync: res.sync_offset ?? 0 })
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [assetId, versionId, enabled, setTcBase, shareToken, shareSession])
}

/** Seconds as the viewer has chosen to read them (timecode, frames or
 *  minutes:seconds), in the version's own timecode and frame rate. */
export function useDisplayTime(): (seconds: number) => string {
  const timeFormat = useReviewStore((s) => s.timeFormat)
  const tcBase = useReviewStore((s) => s.tcBase)
  const fileFps = useReviewStore((s) => versionFps(s.currentVersion) ?? null)
  return React.useCallback(
    (seconds: number) => {
      const base: TimecodeBase | null =
        tcBase ?? (fileFps && fileFps > 0 ? { fps: fileFps, startFrames: 0, dropFrame: false } : null)
      switch (timeFormat) {
        case 'frames':
          return formatFrames(seconds, base?.fps ?? FALLBACK_FPS)
        case 'standard':
          return formatTime(seconds)
        default:
          return formatSourceTimecode(seconds, base)
      }
    },
    [timeFormat, tcBase, fileFps],
  )
}

/** The version on screen's own frame rate (fork): the file's, exactly (24
 *  and 23.976 are different rates). From the version's file details first,
 *  which change with the version at once (the timecode answer is the
 *  previous version's for a moment after a switch), then the timecode
 *  answer; 24 only while neither has said. */
export function useMediaFps(): number {
  const tcFps = useReviewStore((s) => s.tcBase?.fps)
  const fileFps = useReviewStore((s) => versionFps(s.currentVersion) ?? null)
  return (fileFps && fileFps > 0 ? fileFps : null) ?? (tcFps && tcFps > 0 ? tcFps : null) ?? FALLBACK_FPS
}

/** The version on screen as the AAF tools' picture side (fork,
 *  lib/record-clock): its rate, its own start timecode, the cut's picture
 *  sync and its length, for placing the cut's frames in it. */
export function useReviewSourceBase(): SourceBase | null {
  const tcBase = useReviewStore((s) => s.tcBase)
  const duration = useReviewStore((s) => s.currentVersion?.files?.[0]?.duration_seconds ?? null)
  return React.useMemo(() => (tcBase ? { ...tcBase, duration } : null), [tcBase, duration])
}
