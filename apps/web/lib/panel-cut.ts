'use client'

/**
 * Which cut a viewer panel shows (fork): the version loaded in the viewer.
 * The live cut is the newest video's AAF; picking an older video in the
 * stack shows that video's cut from the history, view only.
 */
import useSWR from 'swr'
import { api } from '@/lib/api'
import type { EditImportSummary } from '@/lib/cue-sheet'
import type { CutInfo } from '@/lib/edit-history'

export type PanelCut =
  | { mode: 'live' }
  /** A newer video stacked without its AAF yet. */
  | { mode: 'newer' }
  | { mode: 'loading' }
  /** This version's cut, from the history. */
  | { mode: 'older'; cut: CutInfo }
  /** This version has no AAF. */
  | { mode: 'none' }

export function usePanelCut(
  projectId: string,
  assetId: string,
  versionId: string | undefined,
  imp: EditImportSummary | null | undefined,
): PanelCut {
  const differs = !!(imp?.version_id && versionId && versionId !== imp.version_id)
  const newer = differs && !!imp?.newer_video_without_aaf && versionId === imp?.newest_version_id
  const look = differs && !newer
  const { data } = useSWR<CutInfo[]>(look ? `/projects/${projectId}/edit-history` : null, (k: string) => api.get<CutInfo[]>(k))
  if (newer) return { mode: 'newer' }
  if (!look) return { mode: 'live' }
  if (!data) return { mode: 'loading' }
  const mine = data
    .filter((c) => c.asset_id === assetId && c.version_id === versionId)
    .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
  return mine[0] ? { mode: 'older', cut: mine[0] } : { mode: 'none' }
}
