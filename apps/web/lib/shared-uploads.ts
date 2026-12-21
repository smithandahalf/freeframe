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
import { currentTabId, useUploadStore, visibleFiles, type UploadFile } from '@/stores/upload-store'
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
  // Fork, from newer senders and servers (absent otherwise):
  /** sending | waiting | finalizing | retrying, as the sender said. */
  state?: string | null
  /**
   * What can be concluded: the sender's state while it reports, or
   * `not_moving` (reporting, nothing moving for a minute), `sender_asleep`
   * (it said its computer was going to sleep, and has been quiet since) or
   * `no_reports` (quiet, cause unknown).
   */
  condition?: 'sending' | 'waiting' | 'finalizing' | 'retrying' | 'not_moving' | 'sender_asleep' | 'no_reports' | null
  bytes_sent?: number | null
  eta_s?: number | null
  /** Server time (seconds) the last byte moved. */
  last_progress_at?: number | null
}

const REPORT_MS = 2500
/** A report this often even when the percent hasn't moved: "still here". */
const KEEPALIVE_MS = 15_000

/**
 * What this window says about one of its uploads (fork): its state, bytes
 * sent and how long since a byte moved, by this window's own clock.
 * Null for a row it isn't sending.
 */
export function senderReport(f: UploadFile, bytesPerSecond: number | null, now: number, asleep = false) {
  if (!f.versionId || f.ownerTab !== currentTabId()) return null
  const retrying = f.status === 'interrupted' && (f.autoResume === true || f.queuedResume === true)
  if (f.status !== 'uploading' && !retrying) return null
  const p = Math.round(f.progress * 10) / 10
  const state = retrying ? 'retrying' : f.finalizing ? 'finalizing' : p === 0 && !bytesPerSecond ? 'waiting' : 'sending'
  return {
    percent: Math.min(100, Math.max(0, p)),
    speed: bytesPerSecond,
    bytes_total: f.fileSize || null,
    bytes_sent: f.fileSize ? Math.round((Math.min(100, Math.max(0, p)) / 100) * f.fileSize) : null,
    state,
    quiet_s: f.movedAt ? Math.max(0, Math.round((now - f.movedAt) / 1000)) : null,
    ...(asleep ? { asleep: true } : {}),
  }
}

/** Report this tab's own uploads to the server. Mounted once, app-wide. */
export function useReportUploads() {
  React.useEffect(() => {
    const sent = new Map<string, { p: number; state: string; at: number }>()
    const report = (asleep: boolean) => {
      const state = useUploadStore.getState()
      const rates = useUploadSpeedStore.getState().rates
      const now = Date.now()
      for (const f of visibleFiles(state)) {
        const body = senderReport(f, rates[f.id]?.bytesPerSecond ?? null, now, asleep)
        if (!body || !f.versionId) continue
        const last = sent.get(f.versionId)
        if (!asleep && last && last.state === body.state && Math.abs(last.p - body.percent) < 0.5 && now - last.at < KEEPALIVE_MS) continue
        sent.set(f.versionId, { p: body.percent, state: body.state, at: now })
        void api.post(`/upload/${f.versionId}/progress`, body).catch(() => {})
      }
    }
    const timer = setInterval(() => report(false), REPORT_MS)
    // The Mac app says the computer is going to sleep: say so now, so other
    // windows can tell a sleeping sender from one that vanished.
    const onSleep = () => report(true)
    window.addEventListener('ff-upload-sleep', onSleep)
    return () => {
      clearInterval(timer)
      window.removeEventListener('ff-upload-sleep', onSleep)
    }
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
  if (u.condition !== undefined && u.condition !== null && u.condition !== 'sending') return null
  if (typeof u.eta_s === 'number') return u.eta_s > 0 ? u.eta_s : null
  if (u.phase !== 'uploading' || !u.speed || !u.bytes_total || u.percent === null) return null
  const left = u.bytes_total * (1 - u.percent / 100)
  return left > 0 ? left / u.speed : null
}

/** "3 min ago", from server seconds. */
function ago(at: number, nowMs: number): string {
  const s = Math.max(0, Math.round(nowMs / 1000 - at))
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min ago`
}

function size(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`
  return `${Math.round(n / 1024)} KB`
}

/**
 * The line under a transfer running somewhere else (fork): what it's doing,
 * how far, how fast, and when it last moved, saying only what the sender's
 * reports show. `timeLeft` formats seconds as the panel does.
 */
export function remoteUploadLine(u: SharedUpload, timeLeft: (s: number) => string, nowMs = Date.now()): string {
  const by = u.by_name ? ` · ${u.by_name}` : ''
  if (u.phase !== 'uploading') return `Processing${u.stage === 'finalizing' ? ' (finishing)' : ''}${u.by_name ? ` · from ${u.by_name}` : ''}`
  const lastMoved = typeof u.last_progress_at === 'number' ? ` · last moved ${ago(u.last_progress_at, nowMs)}` : ''
  const heard = typeof u.updated_at === 'number' ? ` · last heard ${ago(u.updated_at, nowMs)}` : ''
  const bytes = typeof u.bytes_sent === 'number' && u.bytes_total ? ` · ${size(u.bytes_sent)} of ${size(u.bytes_total)}` : ''
  switch (u.condition) {
    case 'sender_asleep':
      return `Paused: the sending computer went to sleep${by}${heard}`
    case 'no_reports':
      return `Not reporting: the window sending it stopped reporting${by}${heard}`
    case 'not_moving':
      return `Not moving: the sender is there, nothing sent${lastMoved}${by}`
    case 'waiting':
      return `Waiting for its turn${by}`
    case 'finalizing':
      return `Finalizing${by}`
    case 'retrying':
      return `Reconnecting: the sender will try again${by}${heard}`
    case 'sending': {
      const left = secondsLeft(u)
      const speed = u.speed ? ` · ${size(u.speed)}/s` : ''
      return `Uploading${bytes}${speed}${left !== null ? ` · ${timeLeft(left)}` : ''}${by}`
    }
    default: {
      // An older server or sender: as before.
      if (u.stalled) return `Stalled: the window sending it${u.by_name ? ` (${u.by_name})` : ''} stopped reporting`
      const left = secondsLeft(u)
      return `Uploading${by}${left !== null ? ` · ${timeLeft(left)}` : ''}`
    }
  }
}

/** Whether the transfer reads as not moving, for the amber colour and icon. */
export function remoteUploadStuck(u: SharedUpload): boolean {
  if (u.condition) return u.condition === 'not_moving' || u.condition === 'sender_asleep' || u.condition === 'no_reports' || u.condition === 'retrying'
  return u.stalled
}
