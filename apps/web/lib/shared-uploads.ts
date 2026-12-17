'use client'

/**
 * Uploads seen from every open window (fork).
 *
 * The browser sending an upload is the only one that knows how far it's got,
 * so it reports that to the server every few seconds (`useReportUploads`);
 * every window in the project asks the server what's uploading or processing
 * (`useProjectUploads`) and shows the percent, who's sending it, and the
 * processing percent once it's up.
 */
import * as React from 'react'
import * as navigation from 'next/navigation'
import { api } from '@/lib/api'
import { currentTabId, useUploadStore, visibleFiles } from '@/stores/upload-store'
import { useUploadSpeedStore } from '@/stores/upload-speed-store'

export interface SharedUpload {
  asset_id: string
  version_id: string
  name: string
  folder_id: string | null
  version_number: number
  phase: 'uploading' | 'processing'
  by: string | null
  by_name: string | null
  percent: number | null
  speed: number | null
  bytes_total: number | null
  stage?: string | null
  stalled: boolean
  updated_at: number | null
}

const REPORT_MS = 2500
/** A report this often even when the percent hasn't moved: "still here". */
const KEEPALIVE_MS = 15_000

/** Report this tab's own uploads to the server. Mounted once, app-wide. */
export function useReportUploads() {
  React.useEffect(() => {
    const sent = new Map<string, { p: number; at: number }>()
    const timer = setInterval(() => {
      const state = useUploadStore.getState()
      const rates = useUploadSpeedStore.getState().rates
      const now = Date.now()
      for (const f of visibleFiles(state)) {
        if (f.status !== 'uploading' || !f.versionId || f.ownerTab !== currentTabId()) continue
        const p = Math.round(f.progress * 10) / 10
        const last = sent.get(f.versionId)
        if (last && Math.abs(last.p - p) < 0.5 && now - last.at < KEEPALIVE_MS) continue
        sent.set(f.versionId, { p, at: now })
        void api
          .post(`/upload/${f.versionId}/progress`, {
            percent: Math.min(100, Math.max(0, p)),
            speed: rates[f.id]?.bytesPerSecond ?? null,
            bytes_total: f.fileSize || null,
          })
          .catch(() => {})
      }
    }, REPORT_MS)
    return () => clearInterval(timer)
  }, [])
}

/** The project in the address bar, if any. */
export function useRouteProjectId(): string | null {
  // Tests that stand next/navigation in without useParams throw on reaching
  // for it: the same way every render, so the hooks stay in order.
  let params: { id?: string } | null = null
  try {
    params = navigation.useParams<{ id?: string }>()
  } catch {
    params = null
  }
  const id = params?.id
  return typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id : null
}

/**
 * What's uploading or processing in a project now, from any window. One
 * poll per project however many cards ask (every few seconds while something
 * is moving, now and then otherwise, to notice someone starting one). Its own
 * small store rather than SWR: the uploads panel's tests stand SWR in.
 */
type Feed = { data: SharedUpload[]; listeners: Set<() => void>; timer: ReturnType<typeof setTimeout> | null }
const feeds = new Map<string, Feed>()
const EMPTY: SharedUpload[] = []

function poll(projectId: string) {
  const feed = feeds.get(projectId)
  if (!feed || !feed.listeners.size) return
  api
    .get<SharedUpload[]>(`/projects/${projectId}/uploads/active`)
    .then((data) => {
      feed.data = Array.isArray(data) ? data : EMPTY
      feed.listeners.forEach((l) => l())
    })
    .catch(() => {})
    .finally(() => {
      if (!feed.listeners.size) return
      feed.timer = setTimeout(() => poll(projectId), feed.data.length ? 3000 : 20000)
    })
}

function subscribe(projectId: string, listener: () => void) {
  let feed = feeds.get(projectId)
  if (!feed) {
    feed = { data: EMPTY, listeners: new Set(), timer: null }
    feeds.set(projectId, feed)
  }
  feed.listeners.add(listener)
  if (feed.listeners.size === 1) poll(projectId)
  return () => {
    feed!.listeners.delete(listener)
    if (!feed!.listeners.size && feed!.timer) {
      clearTimeout(feed!.timer)
      feed!.timer = null
    }
  }
}

export function useProjectUploads(projectId: string | null | undefined): SharedUpload[] {
  return React.useSyncExternalStore(
    React.useCallback((l: () => void) => (projectId ? subscribe(projectId, l) : () => {}), [projectId]),
    () => (projectId ? feeds.get(projectId)?.data ?? EMPTY : EMPTY),
    () => EMPTY,
  )
}

export function secondsLeft(u: SharedUpload): number | null {
  if (u.phase !== 'uploading' || !u.speed || !u.bytes_total || u.percent === null) return null
  const left = u.bytes_total * (1 - u.percent / 100)
  return left > 0 ? left / u.speed : null
}
