'use client'

import * as React from 'react'
import Link from 'next/link'
import { ArrowUpCircle, RefreshCw, X } from 'lucide-react'
import { useServerVersion, useUpdateCheck, versionName } from '@/lib/fork-version'

const DISMISS_KEY = 'ff-update-dismissed'
const listeners = new Set<() => void>()

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISS_KEY)
  } catch {
    return null
  }
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function dismiss(commit: string) {
  try {
    window.localStorage.setItem(DISMISS_KEY, commit)
  } catch {
    // private mode: hidden until the page reloads
  }
  listeners.forEach((fn) => fn())
}

/** Bars under the header (fork):
 *  - for everyone, when the server was updated while this page was open:
 *    reload to get the new version;
 *  - for superadmins, when GitHub has changes this server doesn't run yet,
 *    with what they are and a way to update. Dismissed per newest change. */
export function UpdateBanner() {
  const running = useServerVersion()
  // The version this page loaded with: the first one seen.
  const [loadedWith, setLoadedWith] = React.useState<string | null>(null)
  if (running && loadedWith === null) setLoadedWith(running.commit)
  const updatedUnderUs = !!running && !!loadedWith && running.commit !== loadedWith

  const { data: check } = useUpdateCheck()
  const dismissed = React.useSyncExternalStore(subscribe, readDismissed, () => null)
  const [hiddenNow, setHiddenNow] = React.useState<string | null>(null)

  if (updatedUnderUs) {
    return (
      <div role="status" className="flex items-center gap-2 border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-1.5 text-xs text-emerald-300">
        <RefreshCw className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          FreeFrame was updated to {versionName(running)}
          {running?.title ? `: ${running.title}` : ''}. Reload to use it.
        </span>
        <button type="button" onClick={() => window.location.reload()} className="shrink-0 rounded bg-emerald-500/20 px-2 py-0.5 font-medium hover:bg-emerald-500/30">
          Reload
        </button>
      </div>
    )
  }

  const newest = check?.latest?.commit
  if (!check || !check.behind || !newest || newest === dismissed || newest === hiddenNow) return null
  const n = check.behind
  const names = check.changes.slice(0, 3).map((c) => c.title).join(' · ')
  return (
    <div role="status" className="flex items-center gap-2 border-b border-accent/30 bg-accent/10 px-4 py-1.5 text-xs text-text-primary">
      <ArrowUpCircle className="h-3.5 w-3.5 shrink-0 text-accent" />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">Update available</span>
        <span className="text-text-secondary">
          {' '}· {n} new change{n === 1 ? '' : 's'} since {versionName(check.current)}
          <span className="max-sm:hidden">{names ? `: ${names}` : ''}</span>
        </span>
      </span>
      <Link href="/settings/instance/users#updates" className="shrink-0 rounded bg-accent px-2 py-0.5 font-medium text-text-inverse hover:opacity-90">
        See and update
      </Link>
      <button
        type="button"
        aria-label="Hide until the next change"
        title="Hide until the next change"
        onClick={() => {
          setHiddenNow(newest)
          dismiss(newest)
        }}
        className="shrink-0 rounded p-0.5 text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
