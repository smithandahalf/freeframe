'use client'

/**
 * Over a viewer panel showing an older video's cut (fork): it's view only,
 * and a button puts the viewer back on the current cut's video.
 */
import { History } from 'lucide-react'

export function OlderVersionBar({
  number,
  liveNumber,
  onCurrent,
}: {
  number: number | null | undefined
  liveNumber: number | null | undefined
  onCurrent?: () => void
}) {
  return (
    <div className="mx-4 mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
      <History className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="font-medium">v{number ?? '?'}&apos;s cut</span> · view only
      </span>
      {onCurrent && (
        <button type="button" onClick={onCurrent} className="shrink-0 font-medium text-amber-100 underline-offset-2 hover:underline">
          Go to current{liveNumber ? ` (v${liveNumber})` : ''}
        </button>
      )}
    </div>
  )
}
