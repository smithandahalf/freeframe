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

/** 're-edited': cut differently inside at the same length; 'same': no
 *  change, listed only when the pairing is flagged to check. */
export type ChangeKind = 'new' | 'longer' | 'shorter' | 're-edited' | 'same'

export interface UseChange {
  kind: ChangeKind
  delta: number
  /** The old use's record in, and its cue number, when matched. */
  from?: number
  from_cue?: string
  /** Paired about as well with another: worth a look. */
  unsure?: boolean
}

/** What a cut is compared with (fork): `to` the other cut's snapshot;
 *  `mode` auto (the version below in its stack), chosen, or none. */
export interface CompareInfo {
  snapshot_id: string
  to: string | null
  mode: 'auto' | 'chosen' | 'none'
}

export interface CutChanges {
  since: CutInfo
  /** By use ("name@record in", per_use) or, from older servers, by shot ID
   *  or source name. */
  items: Record<string, UseChange>
  removed: { name: string; frames: number; record_in?: number; cue?: string }[]
  unchanged: number
  per_use?: boolean
  /** This cut's snapshot. */
  cut?: string
  /** For a name used more than once: each use's old self ("name@record in"), or null when new. */
  matched?: Record<string, string | null>
  /** Those names' uses in the cut before. */
  olds?: Record<string, { key: string; record_in: number; frames: number; cue?: string }[]>
  /** Uses paired by hand. */
  hand?: string[]
}

/** The change on one use (fork): each use of a piece of music (or a VFX
 *  shot ID) has its own. */
export function placeKey(name: string, recordIn: number) {
  return `${name}@${recordIn}`
}

export function changeFor(changes: CutChanges | null | undefined, name: string, recordIn: number): UseChange | undefined {
  if (!changes) return undefined
  return changes.per_use ? changes.items[placeKey(name, recordIn)] : changes.items[name]
}

/** Pair a use with its old self by hand: an old use's key, 'new', or null
 *  to let it be matched on its own again. */
export function pairUse(cut: string, use: string, match: string | null) {
  return api.put<{ pairs: Record<string, string> }>(`/edit-history/${cut}/pair`, { use, match })
}

export function useEditHistory(projectId: string | undefined) {
  const { data } = useSWR<CutInfo[]>(projectId ? `/projects/${projectId}/edit-history` : null, (k: string) => api.get<CutInfo[]>(k), { dedupingInterval: 5000 })
  return data
}

export function cutLabel(c: CutInfo) {
  const when = c.created_at ? new Date(c.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''
  const v = c.version_number ? `v${c.version_number} · ` : ''
  return { title: c.version_name || c.asset_name || c.sequence_name || c.file_name, detail: v + [c.file_name, when].filter(Boolean).join(' · ') }
}
