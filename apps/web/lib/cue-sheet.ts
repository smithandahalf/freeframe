'use client'

/**
 * Music cue sheets from an Avid AAF (fork): types, loading, timecode and the
 * CSV download. The API reads the AAF (routers/editorial.py); see there for
 * what each field means.
 */
import useSWR from 'swr'
import type { CompareInfo, CutChanges, CutInfo } from '@/lib/edit-history'
import { api } from '@/lib/api'
import { FALLBACK_FPS, frameAt, frameStart } from '@/lib/frame-rate'

export interface EditTrack {
  name: string
  kind: 'sound' | 'picture'
  muted: boolean
  clips: number
  music: boolean
  vfx: boolean
  /** Picture tracks VFX pulls read from. */
  pull?: boolean
}

export interface EditImportSummary {
  file_name: string
  sequence_name: string
  /** Where the picture really cuts (record frames), for picture sync (fork). */
  cut_points?: number[]
  /** The clip each picture cut goes to (fork), beside cut_points. */
  cut_clips?: string[]
  /** Each picture cut's source frame and rate (fork): [src, fps] or null. */
  cut_src?: ([number, number | null] | null)[]
  /** Dissolves and fades on the picture, record frames (fork). */
  picture_fx?: { dissolves: [number, number][]; fades: [number, number, 'in' | 'out'][] }
  /** Effects and transitions on the picture (fork): the Opticals tool. */
  opticals?: OpticalsList
  /** What each VFX shot is made from (fork): the clips under its label. */
  vfx_plates?: VfxPlates[]
  fps: number
  start_frame: number
  reels: { reel: number; frame: number }[]
  tracks: EditTrack[]
  /** Frames the picture runs late against the AAF (fork); null: not checked. */
  frame_offset?: number | null
  shot_count: number
  updated_at: string | null
  /** The video in the stack this AAF goes with, and the newest (fork). */
  version_id?: string
  version_number?: number
  newest_version_id?: string
  newest_version_number?: number
  /** A newer video was stacked and its AAF isn't imported yet. */
  newer_video_without_aaf?: boolean
}

export interface Cue {
  id: string
  cue_number: string
  reel: number
  source_name: string
  record_in: number
  record_out: number
  /** Fades at its start and end, frames, from the AAF (fork): 0 when none. */
  fade_in?: number
  fade_out?: number
  usage: string
  /** What's on screen while it plays (typed). */
  scene: string
  /** The scenes of the cut's continuity it runs through, when that's built. */
  scene_hint?: string
  /** Its thumbnail's time in the cut (seconds), when one was picked. */
  thumb_t?: number | null
  /** On tracker links: its seconds in the video, worked out by the server. */
  start_t?: number
  end_t?: number
  still_t?: number
  notes: string
  needs_review: boolean
  /** Taken off the sheet by hand: no cue number, left out of exports. */
  hidden: boolean
  /** The music itself (fork): its temp and master, shared by every use. */
  files?: import('@/components/editorial/music-files').MusicFiles
  title: string
  composer: string
  publisher: string
  pro: string
  license_status: string
}

export interface CueSheet {
  import: EditImportSummary | null
  cues: Cue[]
  /** Music hidden everywhere in the project that this cut uses. */
  hidden?: string[]
  /** What changed since the cut imported before this one. */
  changes?: CutChanges | null
  /** What this cut is compared with (fork). */
  compare?: CompareInfo | null
  /** Set when this is an older cut, from the history. */
  cut?: CutInfo
}

/** Fields of a cue that can be edited. Title to licence belong to the music
 *  (every use of it changes); usage and notes to this cue. */
export type CueEdit = Partial<Pick<Cue, 'usage' | 'scene' | 'thumb_t' | 'notes' | 'title' | 'composer' | 'publisher' | 'pro' | 'license_status' | 'hidden'>>

/** Cue sheet usage codes (how the music is heard), as PROs and studios list them. */
export const USAGES = [
  ['', '—'],
  ['BI', 'BI · Background instrumental'],
  ['BV', 'BV · Background vocal'],
  ['VI', 'VI · Visual instrumental'],
  ['VV', 'VV · Visual vocal'],
  ['MT', 'MT · Main title'],
  ['ET', 'ET · End title'],
  ['SRC', 'SRC · Source'],
] as const

export const LICENCES = ['', 'Cleared', 'Pending', 'Temp', 'Not cleared', 'Original score'] as const

export function useCueSheet(assetId: string | undefined) {
  const { data, mutate, isLoading, error } = useSWR<CueSheet>(
    assetId ? `/assets/${assetId}/cue-sheet` : null,
    (key: string) => api.get<CueSheet>(key),
  )
  return { sheet: data, mutate, isLoading, error }
}

export async function importAaf(
  assetId: string,
  file: File,
  versionId?: string,
  opts?: { onProgress?: (fraction: number) => void; signal?: AbortSignal },
): Promise<CueSheet> {
  const form = new FormData()
  form.append('file', file)
  // Which video in the stack it goes with (fork); the newest when not said.
  if (versionId) form.append('version_id', versionId)
  return api.uploadWithProgress<CueSheet>(`/assets/${assetId}/edit-import`, form, opts)
}

/** The same, read and saved on the server after the upload (fork): the
 *  answer is a job to follow (lib/import-jobs), and the page can be left. */
export async function importAafInBackground(
  assetId: string,
  file: File,
  versionId?: string,
  opts?: { onProgress?: (fraction: number) => void; signal?: AbortSignal },
): Promise<{ job: string }> {
  const form = new FormData()
  form.append('file', file)
  if (versionId) form.append('version_id', versionId)
  form.append('background', 'true')
  return api.uploadWithProgress<{ job: string }>(`/assets/${assetId}/edit-import`, form, opts)
}

export async function chooseTracks(assetId: string, music: string[], vfx: string[], pull?: string[]): Promise<CueSheet> {
  return api.put<CueSheet>(`/assets/${assetId}/edit-import/tracks`, { music, vfx, ...(pull ? { pull } : {}) })
}

export async function editCue(assetId: string, cueId: string, change: CueEdit): Promise<{ cues: Cue[] }> {
  return api.patch<{ cues: Cue[] }>(`/assets/${assetId}/cues/${cueId}`, change)
}

/** Leave a piece of music off the sheet in every cut of the project, or put it back. */
export async function hideMusic(assetId: string, sourceName: string, hidden: boolean): Promise<CueSheet> {
  return api.put<CueSheet>(`/assets/${assetId}/music-hidden`, { source_name: sourceName, hidden })
}

export function timecode(frame: number, fps: number): string {
  const f = Math.max(0, Math.round(frame))
  const n = Math.max(1, Math.round(fps))
  const s = Math.floor(f / n)
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(f % n)}`
}

/**
 * A record frame as reel-hour timecode (fork): each reel numbered from its
 * own hour, reel 2's first frame 02:00:00:00, as the picture is split into
 * reels for the online and the mix. The reels start at the R1, R2… locators;
 * before the first, reel 1 starts with the sequence.
 */
export function reelTimecode(frame: number, imp: Pick<EditImportSummary, 'fps' | 'start_frame' | 'reels'>): string {
  const fps = Math.max(1, Math.round(imp.fps || 24))
  let reel = 1
  let base = imp.start_frame || 0
  for (const r of [...(imp.reels ?? [])].sort((a, b) => a.frame - b.frame)) {
    if (frame >= r.frame) {
      reel = r.reel
      base = r.frame
    }
  }
  return timecode(reel * 3600 * fps + Math.max(0, frame - base), fps)
}

export function duration(frames: number, fps: number): string {
  const s = Math.round(frames / Math.max(1, fps))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** The cue sheet's count line (fork): the cues shown and their length, and,
 *  when a filter (a reel, a picture change) leaves some out, the whole sheet
 *  too. Hidden cues count in neither. */
export function cueCountLine(
  all: Pick<Cue, 'record_in' | 'record_out' | 'hidden'>[],
  shown: Pick<Cue, 'record_in' | 'record_out'>[],
  fps: number,
  filtered: boolean,
): string {
  const frames = (xs: Pick<Cue, 'record_in' | 'record_out'>[]) => xs.reduce((n, c) => n + (c.record_out - c.record_in), 0)
  const visible = all.filter((c) => !c.hidden)
  const total = duration(frames(visible), fps)
  const n = (k: number) => `${k} ${k === 1 ? 'cue' : 'cues'}`
  if (!filtered) return `${n(visible.length)} · total ${total}`
  return `${shown.length} of ${n(visible.length)} · ${duration(frames(shown), fps)} filtered · ${total} total`
}

/**
 * Where a record frame falls in the video, in seconds. The video's own start
 * timecode (read from the file) wins; without it, the AAF's sequence start is
 * taken to be the video's first frame.
 */
export function frameToSeconds(
  frame: number,
  imp: Pick<EditImportSummary, 'fps' | 'start_frame'>,
  tcBase?: SourceBase | null,
): number {
  const { rate, start } = recordClock(imp, tcBase)
  // The viewer's base carries the cut's picture sync (fork); the trackers'
  // own base doesn't, and they add it themselves.
  return Math.max(0, frameStart(frame - start + (tcBase?.sync ?? 0), rate))
}

type SourceBase = { fps: number; startFrames: number; sync?: number; hasStart?: boolean }

/**
 * How an AAF's record frames map onto this version's picture (fork): one
 * AAF frame per picture frame, at the picture's own exact rate when it is
 * known (24000/1001 for a 23.976 cut, whose AAF the server stores as "24";
 * 24/1 for true 24), counted from the file's own start timecode, or from the
 * sequence's start when the file has none.
 */
export function recordClock(imp: Pick<EditImportSummary, 'fps' | 'start_frame'>, tcBase?: SourceBase | null) {
  const rate = tcBase?.fps || imp.fps || FALLBACK_FPS
  const start = tcBase && tcBase.hasStart !== false ? tcBase.startFrames : imp.start_frame
  return { rate, start }
}

/**
 * The record frame on screen at a time in the video (fork): frameToSeconds
 * the other way, with the same frame rate and start, so a frame's own time
 * comes back as that frame. `offset` is the tool's nudge (frame_offset),
 * which frameToSeconds is given added to the frame.
 */
export function recordFrameAt(
  seconds: number,
  imp: Pick<EditImportSummary, 'fps' | 'start_frame'>,
  tcBase?: SourceBase | null,
  offset = 0,
): number {
  const { rate, start } = recordClock(imp, tcBase)
  return start + frameAt(seconds, rate) - (tcBase?.sync ?? 0) - offset
}

export function downloadCueSheetCsv(name: string, sheet: CueSheet) {
  const fps = sheet.import?.fps || 24
  const rows = [
    ['Cue', 'Reel', 'Title', 'Composer', 'Publisher', 'PRO', 'Usage', 'Scene', 'In', 'Out', 'Reel TC in', 'Reel TC out', 'Duration', 'Licence', 'Source', 'Notes'],
    ...sheet.cues.filter((c) => !c.hidden).map((c) => [
      c.cue_number, String(c.reel), c.title, c.composer, c.publisher, c.pro, c.usage, c.scene || c.scene_hint || '',
      timecode(c.record_in, fps), timecode(c.record_out, fps),
      sheet.import ? reelTimecode(c.record_in, sheet.import) : '', sheet.import ? reelTimecode(c.record_out, sheet.import) : '',
      duration(c.record_out - c.record_in, fps),
      c.license_status, c.source_name, c.notes,
    ]),
  ]
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n')
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${name.replace(/\.[^.]+$/, '')} cue sheet.csv`
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    a.remove()
    URL.revokeObjectURL(url)
  }, 0)
}


/** One optical (fork): an effect on a clip, a transition, or an effect with
 *  no clip under it (on the tracks below, a title, a submaster). */
export interface OpticalFx {
  name: string
  label: string
  settings: string
  keyframed: boolean
}

export interface VfxPlates {
  shot_id: string
  in: number
  out: number
  clips: {
    track: string
    clip: string
    in: number
    out: number
    src: number | null
    src_out: number | null
    src_fps: number | null
    tape: string
    speed: number | null
    effects: string[]
    /** The comp itself, cut in for the shot (fork). */
    comp?: boolean
  }[]
}

export interface Optical {
  track: string
  in: number
  out: number
  /** 'vfx': a VFX shot and the plates under it (fork). */
  kind: 'clip' | 'transition' | 'effect' | 'vfx'
  clip: string
  fx: OpticalFx[]
  /** Its clip's source timecode at its first frame, in frames (fork). */
  src?: number | null
  src_fps?: number | null
  tape?: string
}

export interface OpticalsList {
  rows: Optical[]
  /** The reframe most clips share, left out of the list. */
  standard_framing: string | null
  standard_count: number
  /** Read from the clips' effect names: a cut imported before opticals were. */
  names_only?: boolean
}
