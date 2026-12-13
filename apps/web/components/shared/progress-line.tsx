'use client'

/** A thin progress bar with a line of text (fork). `fraction` null: still
 *  working, amount unknown (a moving stripe). */
import { cn } from '@/lib/utils'

export function ProgressLine({
  label,
  fraction,
  className,
}: {
  label: string
  fraction: number | null
  className?: string
}) {
  const pct = fraction === null ? null : Math.max(2, Math.min(100, Math.round(fraction * 100)))
  return (
    <div className={cn('w-full max-w-md', className)} role="status" aria-live="polite">
      <div className="relative h-1.5 overflow-hidden rounded-full bg-bg-tertiary">
        {pct === null ? (
          <div className="absolute inset-y-0 left-0 w-1/3 rounded-full bg-accent" style={{ animation: 'ff-progress-slide 1.2s ease-in-out infinite' }} />
        ) : (
          <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${pct}%` }} />
        )}
      </div>
      <p className="mt-1 text-xs text-text-secondary">
        {label}
        {pct !== null && ` · ${pct}%`}
      </p>
      <style>{'@keyframes ff-progress-slide { 0% { left: -33% } 100% { left: 100% } }'}</style>
    </div>
  )
}
