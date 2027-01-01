'use client'

import { useMemo } from 'react'
import useSWR from 'swr'
import type { CutInfo } from '@/lib/edit-history'
import { api } from '@/lib/api'
import { useSourceBase } from '@/lib/vfx'
import { pictureShots, sceneResolver, type Picture, type SheetEvidence } from '@/lib/scene-identity'
import type { Transcript, TranscriptSegment } from '@/lib/transcripts'

const options = { dedupingInterval: 5000, shouldRetryOnError: false, revalidateOnFocus: false }

export function useSceneIdentity(project: string, asset: string, version?: string | null, provided?: SheetEvidence | null, lines?: TranscriptSegment[]) {
  const root = version ? '/assets/' + asset : null
  const { data: fetched } = useSWR<SheetEvidence>(root && provided === undefined ? root + '/continuity/sheet' : null,
    (url: string) => api.get<SheetEvidence>(url), options)
  const sheet = provided ?? fetched
  const current = sheet?.version_id === version ? sheet : undefined
  const { data: tracker } = useSWR<{ import: Picture | null }>(root ? root + '/vfx' : null,
    (url: string) => api.get<{ import: Picture | null }>(url), options)
  // A previous cut may have its own snapshot. Never borrow the current AAF
  // or pick arbitrarily between multiple imports linked to the same version.
  const { data: history } = useSWR<CutInfo[]>(root && project && tracker && tracker.import?.version_id !== version
    ? '/projects/' + project + '/edit-history' : null, (url: string) => api.get<CutInfo[]>(url), options)
  const candidates = useMemo(() => Array.isArray(history) ? history.filter(c => c.asset_id === asset && c.version_id === version) : [], [history,asset,version])
  const snapshot = candidates.length === 1 ? candidates[0].id : null
  const { data: older } = useSWR<{ cut: CutInfo; import: Picture }>(snapshot ? '/edit-history/' + snapshot + '/vfx' : null,
    (url: string) => api.get<{ cut: CutInfo; import: Picture }>(url), options)
  const picture = useMemo(() => {
    if (tracker?.import?.version_id === version) return tracker?.import
    if (snapshot && older?.cut?.id === snapshot && older.cut.asset_id === asset && older.cut.version_id === version) {
      return { ...older.import, version_id: version ?? undefined }
    }
    return null
  }, [tracker, version, snapshot, older, asset])
  const matched = !!version && picture?.version_id === version
  const base = useSourceBase(matched ? asset : undefined, version ?? undefined, picture)
  const { data: transcript } = useSWR<Transcript>(matched && !lines ? root + '/versions/' + version + '/transcript' : null,
    (url: string) => api.get<Transcript>(url), options)
  const { fps, startFrames, hasStart, duration } = base ?? {}
  return useMemo(() => {
    const clock = fps && startFrames != null ? { fps, startFrames, hasStart, duration } : null
    const shots = pictureShots(version ?? '', picture, clock, current)
    const resolve = sceneResolver(shots, lines ?? (transcript?.status === 'ready' ? transcript.segments : []), current)
    return { resolve, picture, clock, hasShots: shots.length > 0, continuity: current?.rows }
  }, [version, picture, current, lines, transcript, fps, startFrames, hasStart, duration])
}
