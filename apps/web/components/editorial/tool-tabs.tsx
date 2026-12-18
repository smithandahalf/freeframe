'use client'

/**
 * The tools of one cut as tabs across the top (fork): VFX · Music ·
 * Continuity · ADR · Changes · Cut list · Opticals · Transcript · Conform. Switching
 * keeps the cut, and an older cut picked from the history where the tool
 * can show one.
 */
import * as React from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { cn } from '@/lib/utils'

export const TOOL_TABS = [
  { seg: 'vfx', label: 'VFX', history: true },
  { seg: 'cue-sheet', label: 'Music', history: true },
  { seg: 'continuity', label: 'Continuity', history: false },
  { seg: 'adr', label: 'ADR', history: false },
  { seg: 'changes', label: 'Changes', history: false },
  { seg: 'sync', label: 'Cut list', history: true },
  { seg: 'opticals', label: 'Opticals', history: true },
  { seg: 'transcript', label: 'Transcript', history: false },
  { seg: 'conform', label: 'Conform', history: false },
] as const

export function ToolTabs({ projectId, assetId }: { projectId: string; assetId: string }) {
  const pathname = usePathname()
  const cut = useSearchParams().get('cut')
  const here = pathname.split('/').pop() ?? ''
  const router = useRouter()
  const hrefOf = (t: (typeof TOOL_TABS)[number]) => `/projects/${projectId}/assets/${assetId}/${t.seg}${cut && t.history ? `?cut=${cut}` : ''}`
  // ⌥1–9 (fork): the tabs in order. By the key's place (Digit1…), since ⌥
  // changes the character it types on a Mac.
  const go = React.useRef<(i: number) => void>(() => {})
  React.useEffect(() => {
    go.current = (i) => {
      const t = TOOL_TABS[i]
      if (t) router.push(hrefOf(t))
    }
  })
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey) return
      const m = /^Digit([1-9])$/.exec(e.code)
      if (!m) return
      e.preventDefault()
      go.current(Number(m[1]) - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <nav
      aria-label="Tools for this cut"
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-bg-primary px-3 pt-2 [scrollbar-width:none] sm:px-6 print:hidden"
    >
      {TOOL_TABS.map((t, i) => (
        <Link
          key={t.seg}
          href={hrefOf(t)}
          title={`${t.label} (⌥${i + 1})`}
          className={cn(
            '-mb-px shrink-0 rounded-t-md border-b-2 px-3 pb-2 pt-1 text-sm',
            here === t.seg ? 'border-accent font-medium text-text-primary' : 'border-transparent text-text-tertiary hover:text-text-secondary',
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  )
}
