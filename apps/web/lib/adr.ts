/**
 * The ADR list (fork): lines to re-record, marked on the cut. See
 * apps/api/routers/adr.py.
 */
import type { CutInfo } from '@/lib/edit-history'
import useSWR from 'swr'
import { api } from '@/lib/api'

export interface AdrLine {
  id: string
  number: string
  /** Seconds into the cut's video. */
  t_in: number
  t_out: number
  character: string
  actor: string
  line: string
  reason: string
  scene: string
  status: string
  priority: string
  notes: string
  thumb_t: number | null
  /** Set when a recut couldn't place the line ("Not found in the new cut…"). */
  check?: string
}

export interface AdrList {
  lines: AdrLine[]
  characters: string[]
  actors: string[]
  /** Character → the actor last given for them. */
  cast: Record<string, string>
  reasons: string[]
  statuses: string[]
  priorities: string[]
  /** Set on an older cut's view (fork): read only. */
  cut?: CutInfo
  /** Lines whose picture that older cut doesn't have. */
  not_in_cut?: number
  read_only?: boolean
}

export type AdrEdit = Partial<Omit<AdrLine, 'id'>>

export const REASON_LABEL: Record<string, string> = {
  '': '—', technical: 'Technical', performance: 'Performance', added: 'Added line', changed: 'Changed line', walla: 'Walla / group', other: 'Other',
}
export const STATUS_LABEL: Record<string, { label: string; className: string }> = {
  to_record: { label: 'To record', className: 'bg-white/10 text-text-secondary' },
  scheduled: { label: 'Scheduled', className: 'bg-sky-500/15 text-sky-300' },
  recorded: { label: 'Recorded', className: 'bg-amber-500/15 text-amber-300' },
  approved: { label: 'Approved', className: 'bg-emerald-500/15 text-emerald-300' },
  omit: { label: 'Omit', className: 'bg-white/5 text-text-tertiary line-through' },
}
export const PRIORITY_LABEL: Record<string, string> = { high: 'High', normal: 'Normal', low: 'Low' }

export function useAdr(assetId: string, cutId?: string | null) {
  // An older cut of the video (fork): today's lines where their picture is
  // in it, read only.
  const { data, mutate, isLoading, error } = useSWR<AdrList>(
    `/assets/${assetId}/adr${cutId ? `?cut=${cutId}` : ''}`,
    (k: string) => api.get<AdrList>(k),
  )
  return { list: data, mutate, isLoading, error }
}

export function addAdrLine(assetId: string, body: AdrEdit) {
  return api.post<AdrLine>(`/assets/${assetId}/adr`, body)
}
export function editAdrLine(id: string, body: AdrEdit) {
  return api.patch<AdrLine>(`/adr/${id}`, body)
}
export function deleteAdrLine(id: string) {
  return api.delete(`/adr/${id}`)
}
