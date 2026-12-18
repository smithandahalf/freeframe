'use client'

/**
 * An (i) that explains (fork): opens on hover, or on a tap for touch, in
 * place of a paragraph taking room on the page.
 */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Info } from 'lucide-react'
import { cn } from '@/lib/utils'

export function InfoTip({ children, label = 'About this', className }: { children: React.ReactNode; label?: string; className?: string }) {
  const [open, setOpen] = React.useState(false)
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const hold = (on: boolean) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(on), on ? 80 : 150)
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          onMouseEnter={() => hold(true)}
          onMouseLeave={() => hold(false)}
          className={cn('inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-text-tertiary hover:bg-bg-hover hover:text-text-primary', className)}
        >
          <Info className="h-4 w-4" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          sideOffset={6}
          collisionPadding={12}
          onMouseEnter={() => hold(true)}
          onMouseLeave={() => hold(false)}
          className="z-50 max-w-[min(26rem,calc(100vw-1.5rem))] rounded-xl border border-border bg-bg-elevated p-3 text-[13px] leading-relaxed text-text-secondary shadow-2xl"
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
