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
import useSWR from 'swr'
import { useParams } from 'next/navigation'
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
  const params = useParams<{ id?: string }>()
  const id = params?.id
  return typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id : null
}

/** What's uploading or processing in a project now, from any window. */
export function useProjectUploads(projectId: string | null | undefined) {
  const { data } = useSWR<SharedUpload[]>(
    projectId ? `/projects/${projectId}/uploads/active` : null,
    (k: string) => api.get<SharedUpload[]>(k),
    {
      // Every few seconds while something is moving; now and then otherwise,
      // to notice someone else starting one.
      refreshInterval: (d) => (d && d.length ? 3000 : 20000),
      revalidateOnFocus: true,
      shouldRetryOnError: false,
    },
  )
  return data ?? []
}

export function secondsLeft(u: SharedUpload): number | null {
  if (u.phase !== 'uploading' || !u.speed || !u.bytes_total || u.percent === null) return null
  const left = u.bytes_total * (1 - u.percent / 100)
  return left > 0 ? left / u.speed : null
}
