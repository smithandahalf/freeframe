/**
 * Comps delivered for VFX shots (fork): uploaded by hand into the project's
 * "VFX deliveries" folder, matched to a shot and version by name, checked
 * against the cut, and reviewed (In review, Notes sent, Approved, Final).
 */
import useSWR from 'swr'
import { api } from '@/lib/api'
import { useUploadStore } from '@/stores/upload-store'
import { assetNameFor, uploadMimeFor } from '@/lib/upload-media-types'
import { ensureUploadFolders } from '@/lib/upload-drop'
import { currentSubject } from '@/lib/upload-owner'

export type DeliveryStatus = 'review' | 'notes' | 'approved' | 'final'

export interface DeliveryCheck {
  ok: boolean | null
  text: string
}

export interface Delivery {
  id: string
  shot_id: string
  version: number | null
  status: DeliveryStatus
  note: string
  asset_id: string
  name: string
  version_id: string | null
  thumbnail_url: string | null
  processing: string
  frames: number | null
  /** The frame count is the file's own (false: estimated from its duration). */
  frames_exact?: boolean
  start_tc?: string | null
  /** Which of its frames is the shot's first (fork). head null: it can't be
   *  told (short, or extra frames that could be at either end); guess is
   *  where to start. */
  alignment?: DeliveryAlignment
  fps: number | null
  width: number | null
  height: number | null
  in_cut: boolean
  record_in: number | null
  record_out: number | null
  handles: number | null
  checks: DeliveryCheck[]
  created_at: string | null
  /** The shot's tracker status when set by hand over what its versions
   *  say (deliveries leave it be); null otherwise. */
  tracker_held?: string | null
  /** The folders it's in, inside VFX deliveries ("" at the top). */
  folder: string
}

export interface DeliveryAlignment {
  head: number | null
  how: 'manual' | 'timecode' | 'handles' | 'no_handles' | 'short' | 'ambiguous' | 'unknown'
  guess: number
}

/** Frames before the shot's first in this comp: known, else the guess. */
export function headOf(d: Pick<Delivery, 'alignment' | 'handles'>): { head: number; known: boolean } {
  const a = d.alignment
  if (!a) return { head: d.handles ?? 0, known: false }
  return a.head !== null ? { head: a.head, known: true } : { head: a.guess, known: false }
}

export interface DeliveryList {
  deliveries: Delivery[]
  folder_id: string | null
  shots: string[]
  formats: string[]
}

export const DELIVERY_STATUSES: { value: DeliveryStatus; label: string; className: string }[] = [
  { value: 'review', label: 'In review', className: 'bg-amber-500/20 text-amber-300' },
  { value: 'notes', label: 'Notes sent', className: 'bg-orange-500/20 text-orange-300' },
  { value: 'approved', label: 'Approved', className: 'bg-emerald-500/20 text-emerald-300' },
  { value: 'final', label: 'Final', className: 'bg-green-600/30 text-green-200' },
]

export function deliveryStatus(s: string) {
  return DELIVERY_STATUSES.find((x) => x.value === s) ?? DELIVERY_STATUSES[0]
}

/** "v003", or "—" with no number. */
export function versionLabel(v: number | null | undefined): string {
  return v === null || v === undefined ? '—' : `v${String(v).padStart(3, '0')}`
}

/** Still being made playable. */
export function isProcessing(d: Pick<Delivery, 'processing'>): boolean {
  return d.processing === 'uploading' || d.processing === 'processing'
}

export function useDeliveries(projectId: string | undefined, cut?: string | null) {
  const key = projectId ? `/projects/${projectId}/vfx-deliveries${cut ? `?cut=${cut}` : ''}` : null
  const { data, mutate, isLoading } = useSWR<DeliveryList>(key, (k: string) => api.get<DeliveryList>(k), {
    revalidateOnFocus: false,
    // Fresh uploads show up as the worker makes them playable.
    refreshInterval: (d) => (d?.deliveries.some(isProcessing) ? 5000 : 0),
  })
  return { list: data, mutate, isLoading }
}

/** Each shot's deliveries, newest version first. */
export function byShot(list: Delivery[] | undefined): Map<string, Delivery[]> {
  const out = new Map<string, Delivery[]>()
  for (const d of list ?? []) {
    if (!d.shot_id) continue
    const xs = out.get(d.shot_id) ?? []
    xs.push(d)
    out.set(d.shot_id, xs)
  }
  for (const xs of out.values()) xs.sort((a, b) => (b.version ?? -1) - (a.version ?? -1))
  return out
}

/** The version before this one of the same shot, to compare against. */
export function previousOf(d: Delivery, list: Delivery[] | undefined): Delivery | null {
  const xs = (list ?? []).filter((x) => x.shot_id === d.shot_id && x.id !== d.id && (x.version ?? -1) < (d.version ?? -1))
  xs.sort((a, b) => (b.version ?? -1) - (a.version ?? -1))
  return xs[0] ?? null
}

export async function editDelivery(
  projectId: string,
  id: string,
  change: Partial<Pick<Delivery, 'shot_id' | 'version' | 'status' | 'note'>> & { head_frames?: number | null },
) {
  return api.patch(`/projects/${projectId}/vfx-deliveries/${id}`, change)
}

/** Which of these files can be uploaded as video (not DPX, EXR or MXF). */
export function splitDeliveryFiles(files: File[]): { ok: { file: File; mime: string }[]; skipped: string[] } {
  const ok: { file: File; mime: string }[] = []
  const skipped: string[] = []
  for (const file of files) {
    const mime = uploadMimeFor(file.name, file.type)
    if (mime && mime.startsWith('video/')) ok.push({ file, mime })
    else skipped.push(file.name)
  }
  return { ok, skipped }
}

/** A comp to upload, and the folders it was in (from a dropped folder down). */
export interface DeliveryItem {
  file: File
  dirs: string[]
}

/** Upload comps into the deliveries folder (made the first time), each into
 *  the folders it came in: a vendor's delivery folder, with its date or
 *  version folders inside, stays sorted that way. */
export async function uploadDeliveries(projectId: string, projectName: string | undefined, items: DeliveryItem[]) {
  const dirsOf = new Map(items.map((x) => [x.file, x.dirs]))
  const { ok, skipped } = splitDeliveryFiles(items.map((x) => x.file))
  if (!ok.length) return { started: 0, skipped }
  const { folder_id } = await api.post<{ folder_id: string }>(`/projects/${projectId}/vfx-deliveries/folder`, {})
  const paths = ok.map(({ file }) => dirsOf.get(file) ?? []).filter((d) => d.length > 0)
  const made = paths.length ? await ensureUploadFolders(projectId, folder_id, paths, currentSubject() ?? '') : new Map<string, string | null>()
  const folderOf = (file: File) => {
    const d = dirsOf.get(file) ?? []
    return (d.length ? made.get(JSON.stringify(d)) : null) ?? folder_id
  }
  const ids = useUploadStore.getState().startUploads(
    ok.map(({ file, mime }) => ({ file, assetName: assetNameFor(file.name), folderId: folderOf(file), mimeType: mime })),
    projectId,
    projectName,
    folder_id,
  )
  return { started: ids.length, skipped }
}

/** Deliveries by the folder they're in, folders in name order, each by
 *  shot then newest version first (fork). */
export function byFolder(list: Delivery[] | undefined): [string, Delivery[]][] {
  const folders = new Map<string, Delivery[]>()
  for (const d of list ?? []) folders.set(d.folder || '', [...(folders.get(d.folder || '') ?? []), d])
  for (const xs of folders.values())
    xs.sort((a, b) => (a.shot_id || '~').localeCompare(b.shot_id || '~') || (b.version ?? -1) - (a.version ?? -1))
  return [...folders.entries()].sort(([a], [b]) => a.localeCompare(b))
}

/** The panel's order, as shown: by folder (when there are folders and that's
 *  picked), else unmatched first, then shot by shot, newest version first.
 *  Review's previous and next walk this (fork). */
export function shownOrder(list: Delivery[] | undefined, by: 'shot' | 'folder'): Delivery[] {
  const groups = byFolder(list)
  if (by === 'folder' && groups.some(([f]) => f)) return groups.flatMap(([, xs]) => xs)
  const shots = byShot(list)
  return [...(list ?? []).filter((d) => !d.shot_id), ...[...shots.keys()].sort().flatMap((s) => shots.get(s) ?? [])]
}
