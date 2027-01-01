'use client'

/**
 * The VFX tracker (fork): shots read from the AAF's label track (SubCaps over
 * filler), with what the project knows about each shot ID. See
 * routers/editorial.py.
 */
import useSWR from 'swr'
import { api } from '@/lib/api'
import { parseTimecode } from '@/lib/utils'
import type { EditImportSummary } from '@/lib/cue-sheet'
import type { CompareInfo, CutChanges, CutInfo } from '@/lib/edit-history'
import { duration, frameToSeconds, recordClock, recordFrameAt, reelTimecode, timecode } from '@/lib/cue-sheet'
import { FALLBACK_FPS, frameDuration } from '@/lib/frame-rate'
import type { CutSide, SourceBase } from '@/lib/record-clock'

/** Same frame centres as Quick Look. Read the live clock at keydown, even
 * between row notifications. Prefer an explicit selection across overlaps. */
export function trackerEdge<T extends { record_in: number; record_out: number }>(
  rows: readonly T[], selection: T | undefined, seconds: number, last: boolean,
  imp: CutSide,
  base: Parameters<typeof shotSeconds>[2], offset: number,
) {
  const at = recordFrameAt(seconds, imp, base, offset)
  let row = selection
  if (!row) {
    for (const r of rows) {
      if (r.record_in <= at && at < r.record_out && (!row || r.record_in > row.record_in)) row = r
    }
  }
  if (!row || row.record_out <= row.record_in) return null
  const frame = last ? row.record_out - 1 : row.record_in
  return { row, time: shotSeconds(frame + offset, imp, base) }
}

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
  /** Left off the tracker and its exports (for every place it's cut in). */
  hidden?: boolean
  /** Hidden as a shot (every place it's cut in), from before per-place hiding. */
  hidden_everywhere?: boolean
  /** Handle frames each side for this shot; null: the project's default. */
  handles?: number | null
  /** Values of the project's own columns, by key. */
  extra?: Record<string, string>
  /** On tracker links: seconds as the master tracker places them. */
  start_t?: number
  end_t?: number
  still_t?: number
  /** What its pull would be, from the picture under it (AAFs with video tracks). */
  source?: {
    plates: number
    pieces?: number
    clip?: string
    src_in_tc?: string
    src_out_tc?: string
    missing?: boolean
    speed?: boolean
    short?: boolean
    recut?: boolean
  } | null
}

/** A column the project added to its tracker. */
export interface VfxCustomColumn {
  key: string
  label: string
}

export interface VfxList {
  import: EditImportSummary | null
  shots: VfxShot[]
  columns?: VfxCustomColumn[]
  /** The project's default handle frames each side. */
  handles?: number
  /** What changed since the cut imported before this one. */
  changes?: CutChanges | null
  /** What this cut is compared with (fork). */
  compare?: CompareInfo | null
  /** Set when this is an older cut, from the history. */
  cut?: CutInfo
  /** Tracker links' ready-made shot clips. */
  previews?: VfxPreviews
  /** The AAF had picture tracks to pull from. */
  has_picture?: boolean
}

export interface VfxPreviews {
  confirmed: boolean
  status: 'off' | 'queued' | 'rendering' | 'ready' | 'failed'
  done: number
  total: number
  error?: string | null
}

export type VfxEdit = Partial<Pick<VfxShot, 'description' | 'status' | 'vendor' | 'due_date' | 'notes' | 'hidden'>> & {
  /** -1: back to the project's default. */
  handles?: number
  extra?: Record<string, string>
}

/**
 * Where to put the playhead for a shot's first frame: half a frame in, so
 * rounding never lands on the frame before it.
 */
export function shotSeconds(frame: number, imp: CutSide, tcBase?: SourceBase | null) {
  return frameToSeconds(frame, imp, tcBase) + frameDuration(recordClock(imp, tcBase).rate) / 2
}

export async function setVfxSettings(projectId: string, change: { columns?: VfxCustomColumn[]; handles?: number }) {
  return api.put<{ columns: VfxCustomColumn[]; handles: number }>(`/projects/${projectId}/vfx-settings`, change)
}

/** A shot's handles each side, its cut length, and the frames to pull. */
export function shotFrames(s: VfxShot, defaultHandles = 8) {
  const handles = s.handles ?? defaultHandles
  const cut = s.record_out - s.record_in
  return { handles, cut, total: cut + 2 * handles, custom: s.handles != null }
}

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
  const custom = list.columns ?? []
  const rows = [
    ['Shot', 'Reel', 'In', 'Out', 'Reel TC in', 'Reel TC out', 'Cut frames', 'Length', 'Handles (each side)', 'Total frames', 'Status', 'Vendor', 'Due', 'Description', 'Notes', ...custom.map((c) => c.label)],
    ...list.shots.filter((s) => !s.hidden).map((s) => [
      s.shot_id, String(s.reel), timecode(s.record_in, fps), timecode(s.record_out, fps),
      list.import ? reelTimecode(s.record_in, list.import) : '', list.import ? reelTimecode(s.record_out, list.import) : '',
      String(s.record_out - s.record_in), duration(s.record_out - s.record_in, fps),
      String(shotFrames(s, list.handles).handles), String(shotFrames(s, list.handles).total),
      statusStyle(s.status).label, s.vendor, s.due_date, s.description, s.notes,
      ...custom.map((c) => s.extra?.[c.key] ?? ''),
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

/**
 * The video's own start timecode (fork), as the viewer reads it, so
 * trackers line the AAF's frames up with the picture the same way: a
 * longplay exported from 00:59:59:23 rather than 01:00:00:00 would
 * otherwise sit a frame off.
 */
export function useSourceBase(
  assetId: string | undefined,
  versionId: string | undefined,
  imp?: Pick<EditImportSummary, 'start_frame' | 'fps'> | null,
) {
  const { data } = useSWR<{ start_tc: string | null; fps: number | null }>(
    assetId && versionId ? `/assets/${assetId}/versions/${versionId}/timecode` : null,
    (k: string) => api.get<{ start_tc: string | null; fps: number | null }>(k),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  // Its length, from the version's file details: the same field Review's
  // panels read (useReviewSourceBase), so both decide running time against
  // speed-conformed from the same evidence.
  const { data: versions } = useSWR<{ id: string; files?: { duration_seconds?: number | null }[] }[]>(
    assetId && versionId ? `/assets/${assetId}/versions` : null,
    (k: string) => api.get<{ id: string; files?: { duration_seconds?: number | null }[] }[]>(k),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  if (!data?.fps || data.fps <= 0) return null
  // The picture's rate and its own start timecode as they are: whether that
  // start is the cut's timeline (a leader before 01:00:00:00 is; a review
  // copy reset to 00:00:00:00 isn't) is lib/record-clock's to say, the same
  // rule as Review's panels.
  void imp
  const parsed = data.start_tc ? parseTimecode(data.start_tc, data.fps) : null
  const duration = versions?.find((v) => v.id === versionId)?.files?.[0]?.duration_seconds ?? null
  return { fps: data.fps, startFrames: parsed?.frames ?? 0, hasStart: !!parsed, duration } satisfies SourceBase
}

/**
 * This version's picture's own frame rate (fork): its file's, exactly
 * (24000/1001, 24, 25…), for the picture's own frames: stepping, the shared
 * playhead, frame middles. Never the AAF's rate: a 25 fps copy of a 24 cut
 * steps and remembers in 25ths. `fallback` until the answer arrives, or
 * where there is no version (a link's clip).
 */
export function usePictureRate(assetId: string | undefined, versionId: string | null | undefined, fallback: number | null | undefined): number {
  const { data } = useSWR<{ start_tc: string | null; fps: number | null }>(
    assetId && versionId ? `/assets/${assetId}/versions/${versionId}/timecode` : null,
    (k: string) => api.get<{ start_tc: string | null; fps: number | null }>(k),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  return data?.fps && data.fps > 0 ? data.fps : fallback || FALLBACK_FPS
}

/**
 * The cut's frames per second of this version's picture (fork), for tools
 * that count the cut from the picture's first frame (Conform, Continuity,
 * the picture-change player): lib/record-clock's rate, with the same
 * evidence as everywhere (the picture's rate and length): the picture's own
 * rate on the same timecode base or speed-conformed; the cut's where running
 * time is kept.
 */
export function useCutRate(assetId: string | undefined, versionId: string | null | undefined, cut: CutSide | null): number {
  const base = useSourceBase(assetId, versionId ?? undefined, null)
  if (!cut) return base?.fps || FALLBACK_FPS
  return recordClock(cut, base ? { ...base, hasStart: false, startFrames: 0 } : null).rate
}
