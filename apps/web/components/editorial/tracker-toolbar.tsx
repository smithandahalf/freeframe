'use client'

/**
 * One toolbar for every tracker (fork), so they all read the same way:
 *
 *   Title · the cut ▾ · who's here ......... a couple of this tool's own actions · AAF ▾ · Share & export ▾
 *
 * It stays on one line. On a narrower window the tool's own actions fold into
 * "More ▾" rather than wrapping, and the title gives way first.
 */
import * as React from 'react'
import Link from 'next/link'
import * as Popover from '@radix-ui/react-popover'
import { ChevronDown, MoreHorizontal } from 'lucide-react'
import { cn } from '@/lib/utils'

export function TrackerToolbar({
  title,
  icon,
  cut,
  people,
  primary,
  children,
  className,
}: {
  title: string
  icon?: React.ReactNode
  /** The cut it shows: its picker or badge. */
  cut?: React.ReactNode
  /** Who else is here. */
  people?: React.ReactNode
  /** At most two of this tool's own actions. */
  primary?: React.ReactNode
  /** The menus on the right: AAF, Share & export… */
  children?: React.ReactNode
  className?: string
}) {
  return (
    // On a phone the title takes its own line, and the rest fits the second.
    <div className={cn('ff-tool-head ff-work-actions mb-1 flex shrink-0 min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 print:hidden', className)}>
      <h1 className="inline-flex min-w-0 max-w-full items-center gap-2 truncate text-lg font-semibold text-text-primary max-sm:basis-full">
        {icon}
        <span className="truncate">{title}</span>
      </h1>
      {cut && <div className="min-w-0 max-sm:shrink sm:shrink-0">{cut}</div>}
      {people}
      <div className="min-w-0 flex-1" />
      {primary && (
        <>
          <div className="hidden shrink-0 items-center gap-1.5 min-[1450px]:flex">{primary}</div>
          <div className="shrink-0 min-[1450px]:hidden">
            <ToolbarMenu label="More" icon={<MoreHorizontal className="h-3.5 w-3.5" />}>
              {primary}
            </ToolbarMenu>
          </div>
        </>
      )}
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">{children}</div>
    </div>
  )
}

/** A button that opens a short list of actions. Its items can be buttons,
 *  links, or other controls (an import button, a track picker). */
export function ToolbarMenu({
  label,
  icon,
  children,
  align = 'end',
  width = 'w-72',
}: {
  label: string
  icon?: React.ReactNode
  children: React.ReactNode
  align?: 'start' | 'end'
  width?: string
}) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-bg-secondary px-3 text-sm max-sm:px-2.5 text-text-primary hover:bg-bg-hover data-[state=open]:bg-bg-hover"
        >
          {icon}
          {/* Just the icon on a phone, when there is one. */}
          <span className={icon ? 'max-sm:sr-only' : undefined}>{label}</span>
          <ChevronDown className="h-3.5 w-3.5 opacity-60" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={6}
          className={cn(
            'ff-tool-menu z-50 flex max-h-[70vh] max-w-[calc(100vw-1rem)] flex-col gap-1 overflow-y-auto rounded-xl border border-border bg-bg-elevated p-1.5 shadow-2xl',
            // Controls dropped in (an import button, a picker) line up as rows.
            '[&>*]:w-full [&>button]:justify-start [&>span>button]:w-full [&>span>button]:justify-start',
            width,
          )}
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

const ITEM = 'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-text-primary hover:bg-bg-hover disabled:opacity-50'

export function MenuAction({
  icon,
  children,
  hint,
  onClick,
  disabled,
}: {
  icon?: React.ReactNode
  children: React.ReactNode
  hint?: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={ITEM} title={hint}>
      {icon && <span className="shrink-0 text-text-tertiary">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block">{children}</span>
        {hint && <span className="block text-[11px] text-text-tertiary">{hint}</span>}
      </span>
    </button>
  )
}

export function MenuLink({ icon, href, children, hint }: { icon?: React.ReactNode; href: string; children: React.ReactNode; hint?: string }) {
  return (
    <Link href={href} className={ITEM}>
      {icon && <span className="shrink-0 text-text-tertiary">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block">{children}</span>
        {hint && <span className="block text-[11px] text-text-tertiary">{hint}</span>}
      </span>
    </Link>
  )
}

export function MenuLabel({ children }: { children: React.ReactNode }) {
  return <p className="px-2.5 pb-0.5 pt-1.5 text-[10px] uppercase tracking-wide text-text-tertiary">{children}</p>
}
