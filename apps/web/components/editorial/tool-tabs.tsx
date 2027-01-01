'use client'

/**
 * The tools of one cut as tabs across the top (fork): VFX · Music ·
 * Continuity · ADR · Changes · Cut list (and its Opticals) · Transcript · Conform. Switching
 * keeps the cut, and an older cut picked from the history where the tool
 * can show one.
 */
import * as React from 'react'
import { CutInspector } from './cut-inspector'
import { CutActivity } from './cut-activity'
import { WorkspacePerformance } from './workspace-performance'
import { startSwitch } from '@/lib/workspace-performance'
import { PoweredByBadge } from '@/components/shared/powered-by-badge'
import { Search, FolderOpen } from 'lucide-react'
import Link from 'next/link'
import { Maximize, Minimize, List, PanelRight } from 'lucide-react'
import { useWorkspacePref } from '@/hooks/use-workspace-pref'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { carryPicture, playAcrossKey } from './picture-handoff'
import { cn } from '@/lib/utils'
import type { ReviewTools } from '@/components/review/tools-menu'
import useSWR from 'swr'
import { FROM_REVIEW, TOOLS, reviewHref, toolTarget, type ToolContext, type ToolId, type ToolTarget } from '@/lib/review-tools'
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

function focusPlayer(nav: HTMLElement, focused: HTMLElement, onRemoved: () => void) {
  const owner = nav.parentElement!
  const resize = () => {
    const r = nav.getBoundingClientRect()
    focused.style.setProperty('--focus-top', r.bottom + 'px')
    focused.style.setProperty('--focus-left', r.left + 'px')
    focused.style.setProperty('--focus-width', r.width + 'px')
  }
  // Reserve the original space so taking the stage out of normal flow
  // cannot collapse a scrolled tracker or resize its virtualized list.
  const host = focused.parentElement
  const reserve = host && !focused.hasAttribute('data-review-media') ? host : null
  const oldMin = reserve?.style.minHeight ?? ''
  if (reserve) reserve.style.minHeight = reserve.getBoundingClientRect().height + 'px'
  focused.dataset.ffFocus = ''
  resize()
  const size = new ResizeObserver(resize)
  size.observe(nav)
  const removed = new MutationObserver(() => {
    if (!owner.contains(focused)) onRemoved()
  })
  removed.observe(owner, { childList:true, subtree:true })
  return () => {
    removed.disconnect()
    size.disconnect()
    if (reserve) reserve.style.minHeight = oldMin
    delete focused.dataset.ffFocus
    for (const name of ['top','left','width']) focused.style.removeProperty('--focus-' + name)
  }
}

// Tool pages remount this strip. Reuse recent prefetches when the pointer
// crosses the same tabs again. Navigation still fetches the current route.
const warmedRoutes=new Map<string,number>()
export function ToolTabs({ projectId, assetId, review, info, toggleInfo, onListFocus }: { onListFocus?: (active: boolean) => void; projectId: string; assetId: string; review?: ReviewTools; info?: boolean; toggleInfo?: () => void }) {
  const pathname = usePathname()
  const search = useSearchParams()
  const cut = search.get('cut')
  const page = pathname.split('/').pop() ?? ''
  const here = review ? 'review' : page === 'sync' && search.get('view') === 'opticals' ? 'opticals' : page
  const active = here === 'opticals' ? 'sync' : here
  const [keep, setKeep] = React.useState(true)
  React.useLayoutEffect(() => {
    try { setKeep(localStorage.getItem(playAcrossKey) !== 'off') } catch { setKeep(false) }
  }, [here])
  const setup = React.useRef<HTMLDialogElement>(null)
  const [notice, setNotice] = React.useState({name:'', reason:''})
  const explain = (name:string, reason:string) => {
    setNotice({name,reason})
    setup.current?.showModal()
  }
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
  const warmTimer = React.useRef<number | undefined>(undefined)
  const cancelWarm = React.useCallback(() => window.clearTimeout(warmTimer.current), [])
  React.useEffect(() => cancelWarm, [cancelWarm, here])
  const warm = (href: string) => {
    cancelWarm()
    warmTimer.current = window.setTimeout(() => {
      const now = performance.now()
      for (const [url, at] of warmedRoutes) if (now - at >= 15000) warmedRoutes.delete(url)
      if (warmedRoutes.has(href)) return
      if(warmedRoutes.size>=32)warmedRoutes.clear()
      warmedRoutes.set(href, now)
      router.prefetch(href)
    }, 55)
  }
  const split = ['sync', 'opticals', 'transcript'].includes(here)
  const [hidden, setHidden] = useWorkspacePref<boolean>(here + ':hide-list', false)
  const focusVersion = search.get('version')
  const [focused, setFocused] = React.useState<HTMLElement | null>(null)
  const [listFocus, setListFocus] = React.useState(false)
  const [cycleList, setCycleList] = React.useState(false)
  const [pin,setPin] = React.useState(0)
  const pinKey = 'ff:workspace:default-view:' + here
  const before = React.useRef(new Map<HTMLElement, DOMRect>())
  const inReview = !!review
  const toggleList = React.useCallback(() => {
    const root = strip.current?.parentElement
    if (!root || !window.matchMedia('(min-width: 860px)').matches) return
    if (!listFocus && !inReview && !root.querySelector('.ff-work-split, .ff-changes-list, .ff-work-scroll')) {
      setFocused(null)
      return
    }
    before.current.clear()
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches && !root.querySelector('[data-picture-handoff]')) {
      for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-stage], [data-review-stage]'))) {
        before.current.set(el, el.getBoundingClientRect())
      }
    }
    setFocused(null)
    setListFocus(value => !value)
  }, [listFocus, inReview])
  React.useLayoutEffect(() => {
    onListFocus?.(listFocus)
    if (!before.current.size) return
    // Wait for Review to expose its sidebar before measuring the new bounds.
    const boxes = new Map(before.current)
    before.current.clear()
    const animations: Animation[] = []
    const id = requestAnimationFrame(() => {
      for (const [stage, old] of Array.from(boxes)) {
        if (!stage.isConnected || !old.width || !old.height || !stage.animate || stage.querySelector('[data-picture-handoff]')) continue
        const rect = stage.getBoundingClientRect()
        if (!rect.width || !rect.height) continue
        const x = old.left - rect.left + (old.width - rect.width) / 2
        const y = old.top - rect.top + (old.height - rect.height) / 2
        const scale = Math.min(old.width / rect.width, old.height / rect.height)
        animations.push(stage.animate([
          { transform: 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')' },
          { transform: 'none' },
        ], {duration: 165, easing: 'cubic-bezier(.2,.75,.25,1)'}))
      }
    })
    return () => { cancelAnimationFrame(id); animations.forEach(a => a.cancel()) }
  }, [listFocus, onListFocus])
  React.useLayoutEffect(() => () => onListFocus?.(false), [onListFocus])
  const toggleFocus = React.useCallback(() => {
    setListFocus(false)
    const player = strip.current?.parentElement?.querySelector<HTMLElement>(
      here === 'review' ? '[data-review-media]' : here === 'changes' ? '.ff-change-monitors' : '.ff-edit-player'
    )
    setFocused(old => old ? null : player ?? null)
  }, [here])
  React.useLayoutEffect(() => {
    setFocused(null)
    setListFocus(false)
    let mode = 0
    try { mode = Number(localStorage.getItem(pinKey)) } catch { /* local preference */ }
    setPin(mode)
    const owner = strip.current?.parentElement
    if (!owner || !mode || here === 'conform' || !window.matchMedia('(min-width: 860px)').matches) return
    // A tool may mount before its picture or list. Abandon the default on
    // the first interaction so a late response can never take over.
    const watcher = new MutationObserver(restore)
    const timer = window.setTimeout(stop,8000)
    function stop() {
      watcher.disconnect()
      window.clearTimeout(timer)
      window.removeEventListener('pointerdown',stop,true)
      window.removeEventListener('keydown',stop,true)
    }
    function restore() {
      if (!owner) return
      if (mode === 1) {
        const el = owner.querySelector<HTMLElement>(here === 'review' ? '[data-review-media]' :
          here === 'changes' ? '.ff-change-monitors' : '.ff-edit-player')
        if (!el) return
        setFocused(el)
      } else if (mode === 2) {
        if (here !== 'review' && !owner.querySelector('.ff-work-split, .ff-changes-list, .ff-work-scroll')) return
        setListFocus(true)
      }
      stop()
    }
    window.addEventListener('pointerdown',stop,true)
    window.addEventListener('keydown',stop,true)
    watcher.observe(owner,{childList:true,subtree:true})
    restore()
    return stop
  }, [here, assetId, cut, focusVersion, pinKey])
  React.useLayoutEffect(() => {
    const nav = strip.current
    if (!nav || !focused) return
    return focusPlayer(nav, focused, () => setFocused(null))
  }, [focused])
  React.useLayoutEffect(() => {
    if (here === 'conform') return
    const owner = strip.current?.parentElement
    const wide = window.matchMedia('(min-width: 860px)')
    const syncViewport = () => {
      if (!wide.matches) setListFocus(false)
      setCycleList(!!focused && wide.matches && (inReview ||
        !!owner?.querySelector('.ff-work-split, .ff-changes-list, .ff-work-scroll')))
    }
    syncViewport()
    const grip = (e: Event) => e.target instanceof Element && e.target.closest('[data-list-grip]')
    const dbl = (e: MouseEvent) => {
      if (e.button || e.ctrlKey || e.metaKey) return
      if (here === 'changes' && e.target instanceof Element && e.target.closest('[data-twin] ~ div > span.font-mono')) {
        e.preventDefault()
        toggleFocus()
        return
      }
      if (!wide.matches || !grip(e)) return
      if (e.altKey) { setListFocus(false); return }
      e.preventDefault()
      e.stopPropagation()
      toggleList()
    }
    const down = (e: PointerEvent) => {
      if (listFocus && grip(e)) { e.stopPropagation() }
    }
    const chooseLayout = (e: MouseEvent) => {
      if (listFocus && e.target instanceof Element && e.target.closest('[data-exit-list]')) setListFocus(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || document.fullscreenElement) return
      const listKey = e.shiftKey && e.code === 'KeyL' && wide.matches
      if (!(e.key === 'Escape' && (focused || listFocus)) && !(e.shiftKey && e.code === 'KeyF') && !listKey) return
      if (Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [role="menu"]')).some(el => el.getClientRects().length) ||
        (e.target instanceof Element && e.target.closest('input:not([type="range"]),textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"]'))) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.repeat) return
      if (listKey || (listFocus && e.key === 'Escape')) toggleList()
      else toggleFocus()
    }
    wide.addEventListener('change', syncViewport)
    owner?.addEventListener('dblclick', dbl, true)
    owner?.addEventListener('pointerdown', down, true)
    owner?.addEventListener('click', chooseLayout, true)
    window.addEventListener('keydown', key, true)
    return () => {
      wide.removeEventListener('change', syncViewport)
      owner?.removeEventListener('dblclick', dbl, true)
      owner?.removeEventListener('pointerdown', down, true)
      owner?.removeEventListener('click', chooseLayout, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [focused, listFocus, here, inReview, toggleFocus, toggleList])
  // Opened from Review (fork): the tabs keep it so (and replace rather than
  // stack history), and Back to Review is offered.
  const fromReview = !review && search.get(FROM_REVIEW) === '1'
  const ret = useReviewReturn(fromReview ? assetId : null)
  // A cut selected inside the workspace takes precedence over the version
  // that opened it. Read existing SWR entries without requesting media.
  const videoTool = !review && ret?.assetType !== 'audio'
  const lists = useToolLists(projectId, assetId, videoTool)
  const {data: asset} = useSWR<{latest_version?:{id:string;version_number?:number}|null}>(
    videoTool ? '/assets/' + assetId : null, null)
  const history = search.get('history')
  const {data: build} = useSWR<{version_id?:string|null;version_number?:number|null}>(
    here !== 'continuity' ? null : history ? '/continuity-history/' + history : '/assets/' + assetId + '/continuity/sheet', null)
  const mine = lists.cuts?.filter(c=>c.asset_id === assetId)
  const current = mine?.find(c=>c.current) ?? mine?.[0]
  const selected = cut ? mine?.find(c=>c.id === cut) : current
  const version = !videoTool ? ret?.versionId :
    here === 'conform' ? asset?.latest_version?.id ?? ret?.versionId :
    here === 'continuity' ? search.get('sheetVersion') ?? build?.version_id :
    here === 'transcript' ? focusVersion ?? (cut ? selected?.version_id : asset?.latest_version?.id) :
    selected?.version_id
  const matching = version ? mine?.find(c=>c.version_id === version) : undefined
  const latest = asset?.latest_version
  const ctx: ToolContext | null = version ? {
    projectId, assetId, assetType: ret?.assetType ?? 'video', versionId:version,
    versionNumber: matching?.version_number ?? build?.version_number ??
      (ret?.versionId === version ? ret.versionNumber : latest?.id === version ? latest.version_number ?? 0 : Number(search.get('number')) || 0),
    latestVersionId: latest?.id ?? ret?.latestVersionId ?? null,
    latestVersionNumber: latest?.version_number ?? ret?.latestVersionNumber,
    cuts: lists.cuts, continuity: lists.continuity,
  } : null
  const waitingForCut = !!(videoTool && !version && (cut || history))
  const targetOf = (t: (typeof TOOL_TABS)[number]): ToolTarget => {
    if (review) return review.target(TAB_TOOL[t.seg])
    if (waitingForCut && t.seg !== here) return {disabled:'Checking which cut is on screen…'}
    if (ctx) {
      const tool = TOOLS.find((x) => x.id === TAB_TOOL[t.seg])
      if (tool) {
        const target = toolTarget(tool, ctx)
        if ('disabled' in target) return target
        const [path, query] = target.href.split('?')
        const params = new URLSearchParams(query)
        if (!fromReview) params.delete(FROM_REVIEW)
        // Multiple imports can be attached to the same media version.
        if (cut && selected && tool.older === 'cut') params.set('cut', selected.id)
        return {href:path + (params.toString() ? '?' + params.toString() : '')}
      }
    }
    const q = new URLSearchParams()
    if (fromReview) q.set(FROM_REVIEW, '1')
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
      if (!href && t) {
        const target = targetOf(t)
        if ('disabled' in target) explain(t.label, target.disabled)
        return
      }
      if (!href) return
      if (t && t.seg !== here) startSwitch(t.seg)
      if (!review && t && t.seg !== here) carryPicture(t.seg, assetId)
      if (review && t) review.open(TAB_TOOL[t.seg])
      else if (fromReview) router.replace(href)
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
  const nextView = listFocus ? 'restore' : !focused ? 'picture' : cycleList ? 'list' : 'restore'
  const viewLabel = nextView === 'picture' ? 'Focus picture' : nextView === 'list' ? 'Focus list' : 'Restore layout'
  const cycleView = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (e.shiftKey) {
      const mode = focused ? 1 : listFocus ? 2 : 0
      const value = pin === mode ? 0 : mode
      setPin(value)
      try { localStorage.setItem(pinKey,String(value)) } catch { /* optional */ }
      return
    }
    if (listFocus || nextView === 'list') toggleList()
    else toggleFocus()
  }
  const chooser=React.useRef<HTMLDialogElement>(null)
  const [choosing,choose]=React.useState(false)
  const [compact,setCompact]=useWorkspacePref<boolean>('compact-tools',false)
  const transcriptHref=review?null:hrefOf(TOOL_TABS[6])
  const tabClass = (key: string) => cn(
    'inline-flex shrink-0 items-center border-b-2 whitespace-nowrap focus-visible:outline-offset-[-3px]',
    compact ? 'px-1.5 h-8 text-xs' : 'px-2 lg:px-3 h-10 text-xs min-[1180px]:text-sm',
    active === key ? 'border-accent font-medium text-text-primary' : 'border-transparent text-text-secondary hover:bg-bg-hover hover:text-text-primary',
  )
  return (
    <nav ref={strip} data-list-focus={listFocus ? here : undefined} data-list-hidden={split && hidden && !listFocus ? '' : undefined} aria-label="Tools for this cut"
      onClickCapture={e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
        const tab = (e.target as Element).closest<HTMLElement>('button[data-tab],a[data-tab]')?.dataset.tab
        if ((e.target as Element).closest('[data-setup]')) return
        if (tab && tab !== active) startSwitch(tab)
        if (!review && tab && tab !== active) carryPicture(tab, assetId)
      }}
      className="grid grid-cols-[minmax(max-content,1fr)_max-content_minmax(max-content,1fr)] shrink-0 items-center overflow-x-auto border-b border-border bg-bg-primary px-2 sm:px-3 [scrollbar-width:thin] print:hidden">
      <dialog ref={setup} aria-label="Tool setup" onKeyDown={e=>e.stopPropagation()}
        className="fixed m-auto max-w-[90vw] rounded-xl border border-border bg-bg-secondary p-5 text-sm text-text-primary shadow-xl backdrop:bg-black/60">
        <h2 className="font-medium">{notice.name}</h2>
        <p className="mt-2 text-text-secondary">{notice.reason}</p>
        <p className="mt-1 max-w-sm text-text-secondary">{notice.reason.includes('AAF')
          ? 'A project editor can import the matching AAF from Cut List. Check the video version before importing.'
          : 'Choose the supported version in Review to open this tool.'}</p>
        <div className="mt-4 flex justify-end gap-4">
          {notice.reason.includes('AAF') && <Link className="text-accent" onClick={()=>setup.current?.close()}
            href={`/projects/${projectId}/assets/${assetId}/sync`}>Open current Cut List</Link>}
          <button type="button" onClick={()=>setup.current?.close()}>Close</button>
        </div>
      </dialog>
      <div className="flex items-center gap-1 pr-2 text-xs text-text-tertiary">
        {process.env.NEXT_PUBLIC_BASE_PATH==='/workspace-preview'&&<>
          <CutInspector project={projectId} asset={assetId} version={version} review={!!review} cutId={cut}/>
          <WorkspacePerformance tool={here}/>
        </>}
        {!review && <>
          <PoweredByBadge className={process.env.NEXT_PUBLIC_BASE_PATH==='/workspace-preview'?'mr-2 hidden 2xl:flex':'mr-2 hidden xl:flex'} />
          <Link href={`/projects/${projectId}`} className="rounded p-2 hover:bg-bg-hover" aria-label="Open project" title="Open project"><FolderOpen size={15} /></Link>
          <button type="button" className="rounded p-2 hover:bg-bg-hover" aria-label="Search project" title="Search project" onClick={() => window.dispatchEvent(new Event('ff:search-everywhere'))}><Search size={15} /></button>
        </>}

        {here !== 'conform' && (
          <button type="button" data-cycle-view={nextView}
            className={cn('rounded p-2 hover:bg-bg-hover', (focused || listFocus) && 'text-accent')}
            data-pinned={pin || undefined}
            title={viewLabel + ' · Shift+F picture · Shift+L list · Esc restore · Shift-click to save or clear this view for this tool' +
              (pin ? (pin === 1 ? ' · Picture saved' : ' · List saved') : '')}
            aria-label={viewLabel} onClick={cycleView}>
            {nextView === 'picture' ? <Maximize size={16} /> : nextView === 'list' ? <List size={16} /> : <Minimize size={16} />}
          </button>
        )}
        {split && <button type="button" className="hidden min-[860px]:block rounded p-2 hover:bg-bg-hover"
          disabled={!!focused || listFocus} aria-expanded={listFocus || !hidden} aria-label="Tool list" title={hidden ? 'Show list' : 'Hide list'}
          onClick={() => setHidden(v => !v)}><PanelRight size={16} /></button>}
        {review && toggleInfo && (
          <button type="button" aria-pressed={info} onClick={toggleInfo}
            title="Show the clip, timecodes, VFX and music over the picture"
            className={cn('whitespace-nowrap rounded-md px-2 py-1 hover:bg-bg-hover',info && 'bg-accent-muted text-accent')}>
            Shot info
          </button>
        )}
      </div>
      <div data-workspace-tabs="" className="flex items-center">
      {review ? (
        <span data-tab="review" aria-current="page" className={tabClass('review')}>Review</span>
      ) : (
        <button type="button" data-tab="review" data-testid="back-to-review" title="Back to Review"
          disabled={waitingForCut}
          onClick={() => {
            if (ret && ret.versionId === version && backIsHistory(ret, window.history.length)) {
              router.back()
              return
            }
            const panel = ret ? new URL(ret.href,window.location.origin).searchParams.get('panel') : null
            router.replace(reviewHref(projectId,assetId,version ?? ret?.versionId ?? null,panel))
          }}
          className={tabClass('review')}>Review</button>
      )}
      {ordered.map(t => {
        const target = targetOf(t)
        const label = t.seg === 'sync' ? 'Cut List' : t.seg === 'cue-sheet' ? 'Music' : t.seg === 'changes' ? 'Picture Changes' : t.label
        const attrs = {
          ...(!('disabled' in target) && active !== t.seg ? {
            onPointerEnter: () => warm(target.href), onPointerLeave: cancelWarm,
            onFocus: () => warm(target.href), onBlur: cancelWarm,
          } : {}),
          'data-tab': t.seg,
          'aria-current': active === t.seg ? 'page' as const : undefined,
          className: tabClass(t.seg),
          title: label + ' (⌥' + (TOOL_TABS.indexOf(t) + 1) + ')',
        }
        if ('disabled' in target && target.disabled.startsWith('Checking')) return (
          <span key={t.seg} {...attrs} role="link" aria-busy="true" title={target.disabled}>{label}</span>
        )
        if ('disabled' in target) return (
          <button type="button" key={t.seg} {...attrs} data-setup="" aria-haspopup="dialog"
            title={label + ' · ' + target.disabled} onClick={() => explain(label, target.disabled)}>
            {label}
          </button>
        )
        if (t.seg === 'sync' && here === 'opticals') return (
          <span key={t.seg} {...attrs}>{label}</span>
        )
        return review ? (
          <button type="button" key={t.seg} {...attrs} onClick={() => review.open(TAB_TOOL[t.seg])}>{label}</button>
        ) : (
          <Link key={t.seg} prefetch={false} {...attrs} href={target.href} replace={fromReview}>{label}</Link>
        )
      })}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1 pl-2 text-xs text-text-tertiary">
        {process.env.NEXT_PUBLIC_BASE_PATH==='/workspace-preview' && <button type="button" className="whitespace-nowrap rounded px-2 py-1 text-amber-300 hover:bg-bg-hover" title="Shared project · saved edits are live. Return to production." onClick={()=>{
          const { pathname, search, hash }=window.location
          const root=new URL(window.location.href)
          root.pathname=pathname.slice('/workspace-preview'.length)||'/'
          root.search=search
          root.hash=hash
          window.location.assign(root.href)
        }}>Exit preview</button>}
        {!review&&<>
          <button type="button" className="rounded-md px-2 py-1 hover:bg-bg-hover" onClick={()=>{choose(true);chooser.current?.showModal()}}>Workspace</button>
          <dialog ref={chooser} aria-label="Workspace" onClose={()=>choose(false)} onKeyDown={e=>e.stopPropagation()}
            className="fixed m-auto max-h-[86dvh] w-[min(94vw,520px)] overflow-y-auto space-y-4 rounded-xl border border-border bg-bg-secondary p-4 text-sm text-text-primary shadow-xl backdrop:bg-black/60">
            <div className="flex justify-between"><strong>Open at this position</strong>
              <button type="button" onClick={()=>chooser.current?.close()}>Close</button>
            </div>
            {choosing&&<div className="grid grid-cols-3 gap-1">
              {TOOL_TABS.map((t,i)=>{
                const href=hrefOf(t)
                return href?<Link key={t.seg} href={href} prefetch={false} data-tab={t.seg}
                  className="flex items-center justify-between gap-1 rounded-md bg-bg-primary p-2 text-text-primary hover:bg-bg-hover" onClick={()=>chooser.current?.close()}>
                    {t.label}<kbd className="text-[10px] text-text-tertiary">⌥{i+1}</kbd></Link>:null
              })}
              {transcriptHref&&['Screenplay','Characters','Map'].map(label=><Link key={label} prefetch={false} data-tab="transcript"
                href={transcriptHref+(transcriptHref.includes('?')?'&':'?')+'view='+label.toLowerCase()}
                className="rounded-md p-2 hover:bg-bg-hover" onClick={()=>chooser.current?.close()}>{label==='Map'?'Script Map':label}</Link>)}
            </div>}
            <div className="space-y-2 border-t border-border pt-3">
              <strong>Project tools</strong>
              <div className="flex flex-wrap gap-2">
                {['titles','scripts','running-times','tracker-links'].map((path,i)=>
                  <Link key={path} href={'/projects/'+projectId+'/'+path} prefetch={false} onClick={()=>chooser.current?.close()}
                    className="rounded-md border border-border px-2 py-1.5 text-text-secondary hover:bg-bg-hover">
                    {['Title designer','Screenplay writer','Running times','Tracker history'][i]}</Link>)}
                <Link prefetch={false} href="/sfx" className="rounded-md border border-border px-2 py-1.5 text-text-secondary hover:bg-bg-hover"
                  onClick={()=>chooser.current?.close()}>Sound effects</Link>
              </div>
            </div>
            <label className="flex items-center justify-between gap-2">
              Compact tool tabs
              <input type="checkbox" className="accent-[var(--accent)]" checked={compact} onChange={e=>setCompact(e.target.checked)}/>
            </label>
            {cycleList&&<label className="flex items-center justify-between">Default view for this tool
              <select className="rounded-md bg-bg-primary p-2" value={pin} onChange={e=>{
                const value=Number(e.target.value)
                setPin(value)
                try{localStorage.setItem(pinKey,String(value))}catch{}
              }}><option value="0">Standard</option><option value="1">Picture</option><option value="2">List</option></select>
            </label>}
            {choosing&&<CutActivity project={projectId} asset={assetId} version={version} close={()=>chooser.current?.close()}/>}
          </dialog>
        </>}
        {page !== 'conform' && (
            <button type="button" aria-pressed={keep}
              title="Keep playing the same video across workspaces. Turn off for separate Review and Picture Changes players."
              className={cn('rounded-md px-2 py-1 hover:bg-bg-hover', keep && 'bg-accent-muted text-accent')}
              onClick={() => {
                try {
                  localStorage.setItem(playAcrossKey, keep ? 'off' : 'on')
                  setKeep(!keep)
                } catch { setKeep(false) }
              }}>Keep playing</button>
          )}
      </div>
    </nav>
  )
}
