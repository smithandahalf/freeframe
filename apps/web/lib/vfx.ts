'use client'

/**
 * The VFX tracker (fork): shots read from the AAF's label track (SubCaps over
 * filler), with what the project knows about each shot ID. See
 * routers/editorial.py.
 */
import useSWR from 'swr'
import { api } from '@/lib/api'
import type { EditImportSummary } from '@/lib/cue-sheet'
import { duration, timecode } from '@/lib/cue-sheet'

export interface VfxShot {
  key: string
  shot_id: string
  label: string
  reel: number
  record_in: number
  record_out: number
  description: string
  status: string
  vendor: string
  due_date: string
  notes: string
}

export interface VfxList {
  import: EditImportSummary | null
  shots: VfxShot[]
}

export type VfxEdit = Partial<Pick<VfxShot, 'description' | 'status' | 'vendor' | 'due_date' | 'notes'>>

/** Status, and the colour its chip takes. */
export const VFX_STATUSES: { value: string; label: string; className: string }[] = [
  { value: '', label: 'Not started', className: 'bg-white/10 text-text-secondary' },
  { value: 'Bidding', label: 'Bidding', className: 'bg-violet-500/20 text-violet-300' },
  { value: 'In progress', label: 'In progress', className: 'bg-sky-500/20 text-sky-300' },
  { value: 'Review', label: 'Review', className: 'bg-amber-500/20 text-amber-300' },
  { value: 'Changes', label: 'Changes', className: 'bg-orange-500/20 text-orange-300' },
  { value: 'Approved', label: 'Approved', className: 'bg-emerald-500/20 text-emerald-300' },
  { value: 'Final', label: 'Final', className: 'bg-green-600/30 text-green-200' },
  { value: 'Omitted', label: 'Omitted', className: 'bg-red-500/20 text-red-300 line-through' },
]

export function statusStyle(value: string) {
  return VFX_STATUSES.find((s) => s.value === value) ?? { value, label: value, className: 'bg-white/10 text-text-secondary' }
}

export function useVfx(assetId: string | undefined) {
  const { data, mutate, isLoading } = useSWR<VfxList>(
    assetId ? `/assets/${assetId}/vfx` : null,
    (key: string) => api.get<VfxList>(key),
  )
  return { list: data, mutate, isLoading }
}

export async function editVfxShot(projectId: string, shotId: string, change: VfxEdit) {
  return api.patch<VfxEdit & { shot_id: string }>(`/projects/${projectId}/vfx/${encodeURIComponent(shotId)}`, change)
}

export function downloadVfxCsv(name: string, list: VfxList) {
  const fps = list.import?.fps || 24
  const rows = [
    ['Shot', 'Reel', 'In', 'Out', 'Frames', 'Length', 'Status', 'Vendor', 'Due', 'Description', 'Notes'],
    ...list.shots.map((s) => [
      s.shot_id, String(s.reel), timecode(s.record_in, fps), timecode(s.record_out, fps),
      String(s.record_out - s.record_in), duration(s.record_out - s.record_in, fps),
      statusStyle(s.status).label, s.vendor, s.due_date, s.description, s.notes,
    ]),
  ]
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n')
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${name.replace(/\.[^.]+$/, '')} VFX.csv`
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    a.remove()
    URL.revokeObjectURL(url)
  }, 0)
}
