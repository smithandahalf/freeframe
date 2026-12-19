'use client'

/**
 * Tools, on a phone (fork): the controls above a list fold away behind
 * this, so the list gets the room. Hidden from md up, where they always
 * show. `on` says something folded away is set (a filter, say).
 */
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

export function ToolsToggle({ open, onToggle, on = false, className }: { open: boolean; onToggle: () => void; on?: boolean; className?: string }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className={cn(
        'inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2.5 text-xs font-medium md:hidden',
        open ? 'border-accent bg-accent-muted text-text-primary' : 'border-border text-text-secondary',
        className,
      )}
    >
      Tools
      {on && !open ? <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-label="A filter is on" /> : null}
      <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />
    </button>
  )
}
