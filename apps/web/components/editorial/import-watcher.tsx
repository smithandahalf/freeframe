'use client'

/**
 * Follows the AAF imports running in the background (fork, lib/import-jobs)
 * from any page: when one's in, it says so and refreshes the trackers; when
 * one fails, it says why. An import button on screen following the same
 * import says so itself, so no toast then.
 */
import * as React from 'react'
import { useOptionalToast } from '@/components/shared/toast'
import {
  IMPORTS_EVENT,
  finished,
  forgetImport,
  importJob,
  pendingImports,
  refreshAfterImport,
} from '@/lib/import-jobs'

/** Jobs an import button on screen is following (it reports them itself). */
export const followedHere = new Set<string>()

const KEY = 'ff:aaf-imports'
const subscribe = (cb: () => void) => {
  window.addEventListener(IMPORTS_EVENT, cb)
  window.addEventListener('storage', cb)
  return () => {
    window.removeEventListener(IMPORTS_EVENT, cb)
    window.removeEventListener('storage', cb)
  }
}
const snapshot = () => {
  try {
    return localStorage.getItem(KEY) || '[]'
  } catch {
    return '[]'
  }
}

export function ImportWatcher() {
  const raw = React.useSyncExternalStore(subscribe, snapshot, () => '[]')
  const toast = useOptionalToast()
  const any = raw !== '[]'
  React.useEffect(() => {
    if (!any) return
    let stop = false
    const poll = async () => {
      for (const p of pendingImports()) {
        if (stop) return
        try {
          const j = await importJob(p.job)
          if (!finished(j.state)) continue
          forgetImport(p.job)
          refreshAfterImport(p.assetId)
          if (followedHere.has(p.job)) continue
          if (!toast) continue
          if (j.state === 'done') {
            toast.success(
              j.older
                ? `${p.file} is in, as v${j.older.version_number ?? '?'}'s cut.`
                : `${p.file} is in: the cue sheet, VFX list and cut list are up to date.`,
            )
          } else if (j.state === 'failed') toast.error(`${p.file}: ${j.error || "couldn't be imported"}`)
        } catch {
          // Forgotten by the server (a day on, or restarted): stop asking.
          forgetImport(p.job)
        }
      }
    }
    void poll()
    const id = window.setInterval(() => void poll(), 3000)
    return () => {
      stop = true
      window.clearInterval(id)
    }
  }, [any, toast])
  return null
}
