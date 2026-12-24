'use client'

/**
 * The tools of one cut as tabs across the top (fork): VFX · Music ·
 * Continuity · ADR · Changes · Cut list (and its Opticals) · Transcript · Conform. Switching
 * keeps the cut, and an older cut picked from the history where the tool
 * can show one.
 */
import * as React from 'react'
import { PoweredByBadge } from '@/components/shared/powered-by-badge'
import { Search, FolderOpen } from 'lucide-react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { cn } from '@/lib/utils'
import type { ReviewTools } from '@/components/review/tools-menu'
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
  opticals: 'opticals',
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
  { seg: 'opticals', label: 'Opticals', history: true },
] as const

// Keep the established Option-number shortcuts independent of visual order.
const order = ['vfx', 'cue-sheet', 'changes', 'sync', 'transcript', 'continuity', 'adr', 'conform']
const ordered = order.map(seg => TOOL_TABS.find(t => t.seg === seg)!)

// Bridge the gap between routes with a local still. Never start a second
// playback stream, persist the image, or stretch the picture to fit a panel.
let cancelHandoff: (() => void) | undefined
function carryPicture(tab: string, assetId: string) {
  cancelHandoff?.()
  if (tab === 'conform') return
  const source = document.querySelector<HTMLVideoElement>('[data-picture-version] video')
  const version = source?.closest<HTMLElement>('[data-picture-version]')?.dataset.pictureVersion
  if (!source || !version || source.readyState < 2 || source.seeking) return
  const box = source.getBoundingClientRect()
  if (!box.width || !box.height || !source.videoWidth) return
  const still = document.createElement('canvas')
  still.width = Math.min(1920, source.videoWidth)
  still.height = Math.round(still.width * source.videoHeight / source.videoWidth)
  const ctx = still.getContext('2d')
  if (!ctx) return
  try { ctx.drawImage(source, 0, 0, still.width, still.height) } catch { return }
  const frameTime = source.currentTime
  source.pause()
  if (source.closest('[data-twin="current"]')) {
    document.querySelector<HTMLVideoElement>('[data-twin="previous"] video')?.pause()
  }
  const place = (b: DOMRect) => ({
    left: b.left + 'px', top: b.top + 'px', width: b.width + 'px', height: b.height + 'px',
  })
  Object.assign(still.style, place(box), {
    position: 'fixed', objectFit: 'contain', background: 'black', borderRadius: '8px',
    zIndex: '35', pointerEvents: 'none',
  })
  still.setAttribute('aria-hidden', 'true')
  still.dataset.pictureHandoff = ''
  document.body.appendChild(still)
  let raf = 0
  // Keep the incoming video composited. Hiding the element while it seeks
  // can leave an unpainted frame when the cover is removed in WebKit.
  let destination: HTMLVideoElement | undefined
  const cover = document.createElement('div')
  cover.setAttribute('aria-hidden', 'true')
  Object.assign(cover.style, { position: 'fixed', zIndex: '34', background: 'black', pointerEvents: 'none', borderRadius: '8px' })
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches && typeof still.animate === 'function'
  const target = tab === 'review' ? '[data-review-media] video' :
    tab === 'changes' ? '[data-twin="current"] video' : '[data-workspace-picture] video'
  let moved = false
  let done = false
  let ready = 0
  const close = () => {
    cancelAnimationFrame(raf)
    window.clearTimeout(timer)
    cover.remove()
    still.remove()
    if (cancelHandoff === close) cancelHandoff = undefined
  }
  const timer = window.setTimeout(close, 3500)
  cancelHandoff = close
  const tick = () => {
    raf = requestAnimationFrame(tick)
    if (!location.pathname.split('/').includes(assetId)) return close()
    const active = document.querySelector('[data-tab][aria-current="page"]')?.getAttribute('data-tab')
    if (active !== (tab === 'opticals' ? 'sync' : tab)) return
    if ((tab === 'opticals' || tab === 'sync') && !document.querySelector('[data-cut-view="' + tab + '"][aria-current="page"]')) return
    const video = document.querySelector<HTMLVideoElement>(target)
    if (!video) return
    if (destination && destination !== video) return close()
    if (video.closest<HTMLElement>('[data-picture-version]')?.dataset.pictureVersion !== version) return close()
    const dest = video.getBoundingClientRect()
    if (!dest.width || !dest.height) return
    if (!moved) {
      moved = true
      destination = video
      const duration = motion ? 190 : 0
      Object.assign(cover.style, place(dest))
      document.body.appendChild(cover)
      Object.assign(still.style, place(dest))
      if (duration && typeof still.animate === 'function') {
        still.animate([place(box), place(dest)], {duration, easing:'cubic-bezier(.2,.75,.25,1)'}).onfinish = () => { done = true }
      } else done = true
    }
    if (video.error || !video.paused) return close()
    ready = !video.seeking && video.readyState >= 2 ? ready + 1 : 0
    if (done) {
      Object.assign(still.style, place(dest))
      cover.remove()
    }
    if (done && ready >= 3) {
      cancelAnimationFrame(raf)
      // Blend only the cover away over an already visible, opaque video.
      if (motion && Math.abs(video.currentTime - frameTime) < 0.003) {
        still.animate([{opacity:1}, {opacity:0}], {duration:65, fill:'forwards'}).onfinish = close
      } else close()
    }
  }
  raf = requestAnimationFrame(tick)
}

// Keep the same cut, version and return path while switching views.
export function CutViews({ assetId }: { assetId: string }) {
  const pathname = usePathname()
  const params = useSearchParams()
  const opticals = params.get('view') === 'opticals'
  return (
    <div role="group" aria-label="Cut List view" className="inline-flex shrink-0 rounded-lg border border-border bg-bg-secondary p-0.5 text-xs">
      {['Cuts', 'Opticals'].map((label, i) => {
        const next = new URLSearchParams(params.toString())
        if (i) next.set('view', 'opticals')
        else next.delete('view')
        const chosen = Boolean(i) === opticals
        const key = i ? 'opticals' : 'sync'
        const style = 'rounded-md px-3 py-1.5 font-medium'
        return chosen ? (
          <span key={key} data-cut-view={key} aria-current="page" className={cn(style, 'bg-accent-muted text-accent')}>{label}</span>
        ) : (
          <Link key={key} replace scroll={false} data-cut-view={key}
            href={pathname + (next.toString() ? '?' + next.toString() : '')}
            onClick={e => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) carryPicture(key, assetId)
            }}
            className={cn(style, 'text-text-secondary hover:bg-bg-hover hover:text-text-primary')}>{label}</Link>
        )
      })}
    </div>
  )
}

export function ToolTabs({ projectId, assetId, review }: { projectId: string; assetId: string; review?: ReviewTools }) {
  const pathname = usePathname()
  const search = useSearchParams()
  const cut = search.get('cut')
  const page = pathname.split('/').pop() ?? ''
  const here = review ? 'review' : page === 'sync' && search.get('view') === 'opticals' ? 'opticals' : page
  const active = here === 'opticals' ? 'sync' : here
  const strip = React.useRef<HTMLElement>(null)
  React.useLayoutEffect(() => {
    const nav = strip.current
    const selected = nav?.querySelector<HTMLElement>('[aria-current="page"]')
    if (!nav || !selected) return
    const box = nav.getBoundingClientRect()
    const rect = selected.getBoundingClientRect()
    if (rect.right > box.right || rect.left < box.left) nav.scrollLeft += rect.left - box.left - (box.width - rect.width) / 2
  }, [here])
  const router = useRouter()
  // Opened from Review (fork): the tabs keep it so (and replace rather than
  // stack history), and Back to Review is offered.
  const fromReview = !review && search.get(FROM_REVIEW) === '1'
  const ret = useReviewReturn(fromReview ? assetId : null)
  // From Review, each tab opens for the version Review was on, by the same
  // rules as Tools ▾ (lib/review-tools), or is greyed out saying why: never
  // another cut. Otherwise the tabs are as they always were.
  const lists = useToolLists(projectId, assetId, Boolean(ret) && ret?.assetType === 'video')
  const ctx: ToolContext | null = ret ? { ...ret, cuts: lists.cuts, continuity: lists.continuity } : null
  const targetOf = (t: (typeof TOOL_TABS)[number]): ToolTarget => {
    if (review) return review.target(TAB_TOOL[t.seg])
    if (ctx) {
      const tool = TOOLS.find((x) => x.id === TAB_TOOL[t.seg])
      if (tool) return toolTarget(tool, ctx)
    }
    const q = new URLSearchParams()
    if (t.seg === 'opticals') q.set('view', 'opticals')
    if (cut && t.history) q.set('cut', cut)
    const s = q.toString()
    return { href: `/projects/${projectId}/assets/${assetId}/${t.seg === 'opticals' ? 'sync' : t.seg}${s ? `?${s}` : ''}` }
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
      if (t && t.seg !== here) carryPicture(t.seg, assetId)
      if (review && t) review.open(TAB_TOOL[t.seg])
      else if (ctx) router.replace(href)
      else router.push(href)
    }
  })
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.defaultPrevented) return
      if ((e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable=true],[role=dialog],[role=menu]')) return
      const m = /^Digit([1-9])$/.exec(e.code)
      if (!m) return
      e.preventDefault()
      go.current(Number(m[1]) - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const tabClass = (key: string) => cn(
    'inline-flex shrink-0 items-center border-b-2 px-2 lg:px-3 h-10 text-xs min-[1180px]:text-sm whitespace-nowrap focus-visible:outline-offset-[-3px]',
    active === key ? 'border-accent font-medium text-text-primary' : 'border-transparent text-text-secondary hover:bg-bg-hover hover:text-text-primary',
  )
  return (
    <nav ref={strip} aria-label="Tools for this cut"
      onClickCapture={e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
        const tab = (e.target as Element).closest<HTMLElement>('button[data-tab],a[data-tab]')?.dataset.tab
        if (tab && tab !== active) carryPicture(tab, assetId)
      }}
      className="flex shrink-0 items-center overflow-x-auto border-b border-border bg-bg-primary px-2 sm:px-3 [scrollbar-width:thin] print:hidden">
      {review ? (
        <span data-tab="review" aria-current="page" className={tabClass('review')}>Review</span>
      ) : (
        <button type="button" data-tab="review" data-testid="back-to-review" title="Back to Review"
          onClick={() => {
            if (ret && backIsHistory(ret, window.history.length)) router.back()
            else router.replace(ret?.href ?? `/projects/${projectId}/assets/${assetId}`)
          }}
          className={tabClass('review')}>Review</button>
      )}
      {ordered.map(t => {
        const target = targetOf(t)
        const label = t.seg === 'sync' ? 'Cut List' : t.seg === 'cue-sheet' ? 'Music' : t.seg === 'changes' ? 'Picture Changes' : t.label
        const attrs = {
          'data-tab': t.seg,
          'aria-current': active === t.seg ? 'page' as const : undefined,
          className: tabClass(t.seg),
          title: label + ' (⌥' + (TOOL_TABS.indexOf(t) + 1) + ')',
        }
        if ('disabled' in target) return (
          <span key={t.seg} {...attrs} role="link" aria-disabled="true"
            title={label + ' · ' + target.disabled} className={cn(attrs.className,'cursor-not-allowed opacity-40')}>
            {label}
          </span>
        )
        if (t.seg === 'sync' && here === 'opticals') return (
          <span key={t.seg} {...attrs}>{label}</span>
        )
        return review ? (
          <button type="button" key={t.seg} {...attrs} onClick={() => review.open(TAB_TOOL[t.seg])}>{label}</button>
        ) : (
          <Link key={t.seg} {...attrs} href={target.href} replace={Boolean(ctx)}>{label}</Link>
        )
      })}
      <div className="ml-auto flex shrink-0 items-center gap-1 pl-2 text-xs text-text-tertiary">
        {!review && <>
          <PoweredByBadge className="mr-2 hidden xl:flex" />
          <Link href={`/projects/${projectId}`} className="rounded p-2 hover:bg-bg-hover" aria-label="Open project" title="Open project"><FolderOpen size={15} /></Link>
          <button type="button" className="rounded p-2 hover:bg-bg-hover" aria-label="Search project" title="Search project" onClick={() => window.dispatchEvent(new Event('ff:search-everywhere'))}><Search size={15} /></button>
        </>}
        <span className="hidden px-2 xl:block" title="Workspace preview · edits are saved to the real project">Preview</span>
      </div>
    </nav>
  )
}
