'use client'

/**
 * The tools of one cut as tabs across the top (fork): VFX · Music ·
 * Continuity · ADR · Changes · Cut list (and its Opticals) · Transcript · Conform. Switching
 * keeps the cut, and an older cut picked from the history where the tool
 * can show one.
 */
import * as React from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { cn } from '@/lib/utils'
import { ArrowLeft } from 'lucide-react'
import { FROM_REVIEW } from '@/lib/review-tools'
import { backIsHistory, readReturn, type ReviewReturn } from '@/lib/review-return'

/** The way back to Review for this asset, read from this tab's storage
 *  after hydration (never on the server). */
function useReviewReturn(assetId: string | null): ReviewReturn | null {
  const raw = React.useSyncExternalStore(
    () => () => {},
    () => (assetId ? JSON.stringify(readReturn(assetId)) : 'null'),
    () => 'null',
  )
  return React.useMemo(() => JSON.parse(raw) as ReviewReturn | null, [raw])
}

export const TOOL_TABS = [
  { seg: 'vfx', label: 'VFX', history: true },
  { seg: 'cue-sheet', label: 'Music', history: true },
  { seg: 'continuity', label: 'Continuity', history: false },
  { seg: 'adr', label: 'ADR', history: false },
  { seg: 'changes', label: 'Changes', history: false },
  { seg: 'sync', label: 'Cut list', history: true },
  { seg: 'transcript', label: 'Transcript', history: false },
  { seg: 'conform', label: 'Conform', history: false },
] as const

export function ToolTabs({ projectId, assetId }: { projectId: string; assetId: string }) {
  const pathname = usePathname()
  const search = useSearchParams()
  const cut = search.get('cut')
  const here = pathname.split('/').pop() ?? ''
  const router = useRouter()
  // Opened from Review (fork): the tabs keep it so (and replace rather than
  // stack history), and Back to Review is offered.
  const fromReview = search.get(FROM_REVIEW) === '1'
  const ret = useReviewReturn(fromReview ? assetId : null)
  const hrefOf = (t: (typeof TOOL_TABS)[number]) => {
    const q = new URLSearchParams()
    if (cut && t.history) q.set('cut', cut)
    if (fromReview) q.set(FROM_REVIEW, '1')
    const s = q.toString()
    return `/projects/${projectId}/assets/${assetId}/${t.seg}${s ? `?${s}` : ''}`
  }
  // ⌥1–9 (fork): the tabs in order. By the key's place (Digit1…), since ⌥
  // changes the character it types on a Mac.
  const go = React.useRef<(i: number) => void>(() => {})
  React.useEffect(() => {
    go.current = (i) => {
      const t = TOOL_TABS[i]
      if (!t) return
      if (fromReview) router.replace(hrefOf(t))
      else router.push(hrefOf(t))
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
      {ret && (
        <button
          type="button"
          data-testid="back-to-review"
          title="Back to Review, at the frame you're on now"
          onClick={() => {
            if (backIsHistory(ret, window.history.length)) router.back()
            else router.replace(ret.href)
          }}
          className="-mb-px mr-2 inline-flex shrink-0 items-center gap-1 rounded-md px-2 pb-2 pt-1 text-sm text-text-secondary outline-none hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent"
        >
          <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
          Back to Review
        </button>
      )}
      {TOOL_TABS.map((t, i) => (
        <Link
          key={t.seg}
          href={hrefOf(t)}
          replace={fromReview}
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
