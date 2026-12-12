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
}

export type ChangeKind = 'new' | 'longer' | 'shorter'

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
  return { title: c.asset_name || c.sequence_name || c.file_name, detail: [c.file_name, when].filter(Boolean).join(' · ') }
}
