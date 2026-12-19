'use client'

/**
 * Background AAF imports (fork): the AAF goes up, and the server reads and
 * saves it after answering, so the page can be left. Each import's job is
 * kept in this browser until it's done; the watcher in the dashboard says
 * when it is, on whatever page you're on, and refreshes the trackers.
 */
import { mutate as globalMutate } from 'swr'
import { api } from '@/lib/api'

export type ImportJobState = 'queued' | 'reading' | 'saving' | 'done' | 'failed' | 'cancelled'
export interface ImportJob {
  job: string
  state: ImportJobState
  asset_id: string
  file?: string
  error?: string
  replaced?: boolean
  older?: { version_number: number | null } | null
  sequence?: string
}
export type PendingImport = { job: string; assetId: string; file: string; at: number }

const KEY = 'ff:aaf-imports'
export const IMPORTS_EVENT = 'ff:aaf-imports'

export function pendingImports(): PendingImport[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]')
    // A day old: the server has forgotten it.
    return Array.isArray(v) ? v.filter((p: PendingImport) => Date.now() - p.at < 86_400_000) : []
  } catch {
    return []
  }
}

function save(list: PendingImport[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {
    // private mode: the page that started it still follows it
  }
  window.dispatchEvent(new Event(IMPORTS_EVENT))
}

export function trackImport(p: PendingImport) {
  save([...pendingImports().filter((x) => x.job !== p.job), p])
}

export function forgetImport(job: string) {
  save(pendingImports().filter((x) => x.job !== job))
}

export function importJob(job: string) {
  return api.get<ImportJob>(`/edit-import/jobs/${job}`)
}

export function cancelImport(job: string) {
  return api.delete(`/edit-import/jobs/${job}`)
}

export const finished = (s: ImportJobState) => s === 'done' || s === 'failed' || s === 'cancelled'

/** Everything that shows a cut's AAF, fetched again once one's in. */
export function refreshAfterImport(assetId: string) {
  void globalMutate(`/assets/${assetId}/cue-sheet`)
  void globalMutate(`/assets/${assetId}/vfx`)
  void globalMutate((k) => typeof k === 'string' && (k.includes('/edit-history') || k.includes(`/assets/${assetId}/`)))
}
