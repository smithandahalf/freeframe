'use client'

/**
 * Cut history (fork): every AAF imported in a project, and what changed in a
 * cut since the one imported before it. See routers/editorial.py.
 */
import useSWR from 'swr'
import { api } from '@/lib/api'

export interface CutInfo {
  id: string
  asset_id: string
  asset_name: string
  version_id: string | null
  file_name: string
  sequence_name: string
  created_at: string | null
  shot_count?: number
  music_count?: number
  /** The cut's own file (fork), without extension, and its version number:
   *  a stack's name is its newest file's, the same for every cut in it. */
  version_name?: string
  version_number?: number | null
  /** The cut its video's trackers show (fork): its newest video's AAF. */
  current?: boolean
}

export type ChangeKind = 'new' | 'longer' | 'shorter'

/** What a cut is compared with (fork): `to` the other cut's snapshot;
 *  `mode` auto (the version below in its stack), chosen, or none. */
export interface CompareInfo {
  snapshot_id: string
  to: string | null
  mode: 'auto' | 'chosen' | 'none'
}

export interface CutChanges {
  since: CutInfo
  /** By shot ID (VFX) or source name (music). */
  items: Record<string, { kind: ChangeKind; delta: number }>
  removed: { name: string; frames: number }[]
  unchanged: number
}

export function useEditHistory(projectId: string | undefined) {
  const { data } = useSWR<CutInfo[]>(projectId ? `/projects/${projectId}/edit-history` : null, (k: string) => api.get<CutInfo[]>(k))
  return data
}

export function cutLabel(c: CutInfo) {
  const when = c.created_at ? new Date(c.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''
  const v = c.version_number ? `v${c.version_number} · ` : ''
  return { title: c.version_name || c.asset_name || c.sequence_name || c.file_name, detail: v + [c.file_name, when].filter(Boolean).join(' · ') }
}
