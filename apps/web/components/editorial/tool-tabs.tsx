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
import { FROM_REVIEW, TOOLS, toolTarget, type ToolContext, type ToolId, type ToolTarget } from '@/lib/review-tools'
import { useToolLists } from '@/components/review/tools-menu'

/** Each tab's tool in Tools ▾ (lib/review-tools). */
const TAB_TOOL: Record<string, ToolId> = {
  vfx: 'vfx',
  'cue-sheet': 'cue-sheet',
  continuity: 'continuity',
  adr: 'adr',
  changes: 'changes',
  sync: 'cut-list',
  transcript: 'transcript',
  conform: 'conform',
}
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
  // From Review, each tab opens for the version Review was on, by the same
  // rules as Tools ▾ (lib/review-tools), or is greyed out saying why: never
  // another cut. Otherwise the tabs are as they always were.
  const lists = useToolLists(projectId, assetId, Boolean(ret) && ret?.assetType === 'video')
  const ctx: ToolContext | null = ret ? { ...ret, cuts: lists.cuts, continuity: lists.continuity } : null
  const targetOf = (t: (typeof TOOL_TABS)[number]): ToolTarget => {
    if (ctx) {
      const tool = TOOLS.find((x) => x.id === TAB_TOOL[t.seg])
      if (tool) return toolTarget(tool, ctx)
    }
    const q = new URLSearchParams()
    if (cut && t.history) q.set('cut', cut)
    const s = q.toString()
    return { href: `/projects/${projectId}/assets/${assetId}/${t.seg}${s ? `?${s}` : ''}` }
  }
  const hrefOf = (t: (typeof TOOL_TABS)[number]) => {
    const target = targetOf(t)
    return 'href' in target ? target.href : null
  }
  // ⌥1–9 (fork): the tabs in order. By the key's place (Digit1…), since ⌥
  // changes the character it types on a Mac.
  const go = React.useRef<(i: number) => void>(() => {})
  React.useEffect(() => {
    go.current = (i) => {
      const t = TOOL_TABS[i]
      const href = t ? hrefOf(t) : null
      if (!href) return
      if (ctx) router.replace(href)
      else router.push(href)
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
      <span className="mr-2 self-center whitespace-nowrap pb-2 text-xs text-text-tertiary" title="Workspace preview · edits are saved to the real project">Preview</span>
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
      {TOOL_TABS.map((t, i) => {
        const target = targetOf(t)
        const tabClass = cn(
          '-mb-px shrink-0 rounded-t-md border-b-2 px-3 pb-2 pt-1 text-sm',
          here === t.seg ? 'border-accent font-medium text-text-primary' : 'border-transparent text-text-tertiary hover:text-text-secondary',
        )
        if ('disabled' in target) {
          return (
            <span
              key={t.seg}
              role="link"
              aria-disabled="true"
              data-tab={t.seg}
              title={`${t.label}: ${target.disabled}`}
              className={cn(tabClass, 'cursor-not-allowed opacity-40 hover:text-text-tertiary')}
            >
              {t.label}
            </span>
          )
        }
        return (
          <Link
            key={t.seg}
            href={target.href}
            replace={Boolean(ctx)}
            data-tab={t.seg}
            title={`${t.label} (⌥${i + 1})`}
            className={tabClass}
          >
            {t.label}
          </Link>
        )
      })}
    </nav>
  )
}
