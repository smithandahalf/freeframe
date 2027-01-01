'use client'

/**
 * Tools ▾ on the Review viewer, and the panels' "Open full workspace"
 * (fork): the editorial workspaces for the asset and version on screen, at
 * the frame on screen (lib/review-tools says where each opens, or why it
 * can't). Opening one remembers how to come back: the workspace shows Back
 * to Review, which returns to this asset, version and panel, at wherever the
 * playhead is by then, paused.
 */
import { carryPicture } from '@/components/editorial/picture-handoff'
import * as React from 'react'
import { useRouter } from 'next/navigation'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { ChevronDown, Maximize2, Wrench } from 'lucide-react'
import { menuContentClass, menuItemClass, menuLabelClass } from '@/components/shared/item-menu'
import { cn } from '@/lib/utils'
import { flushPlayhead, playheadKey } from '@/lib/playhead'
import { reviewHref, TOOLS, toolTarget, type ToolContext, type ToolId, type ToolTarget } from '@/lib/review-tools'
import { rememberReturn } from '@/lib/review-return'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { useEditHistory } from '@/lib/edit-history'
import { returnContext } from '@/lib/review-tools'

export interface ReviewTools {
  target: (id: ToolId) => ToolTarget
  open: (id: ToolId, row?: string) => void
  prefetch?: (href: string) => void
}

const ReviewToolsContext = React.createContext<ReviewTools | null>(null)

/** What the tools' availability is read from (video only): the project's
 *  cut history and Continuity's builds by version. */
export function useToolLists(projectId: string | undefined, assetId: string | undefined, video: boolean) {
  const cuts = useEditHistory(video ? projectId : undefined)
  const { data: continuity } = useSWR<{ current: string | null; history: { id: string; version_number: number | null }[] }>(
    video && assetId ? `/assets/${assetId}/continuity/versions` : null,
    (k: string) => api.get(k),
    { revalidateOnFocus: false, dedupingInterval: 5000 },
  )
  return { cuts, continuity }
}

/** For the viewer panels' expand buttons. */
export function useReviewTools(): ReviewTools | null {
  return React.useContext(ReviewToolsContext)
}

/**
 * The page's part: what the tools open for, and the panel to come back to.
 * Opening a workspace first puts the version and panel into this page's own
 * address (replacing it, no new history entry), so the browser's Back and
 * Back to Review both come back to exactly this.
 */
export function useReviewToolsValue(ctx: ToolContext | null, panel: string): ReviewTools | null {
  const router = useRouter()
  // Straight from this render's version and cut history (Codex): the menu
  // and the panels' buttons are right the moment either changes.
  const target = React.useCallback(
    (id: ToolId): ToolTarget => {
      const tool = TOOLS.find((t) => t.id === id)
      if (!ctx || !tool) return { disabled: 'Not available' }
      return toolTarget(tool, ctx)
    },
    [ctx],
  )
  const open = React.useCallback(
    (id: ToolId, row?: string) => {
      const c = ctx
      if (!c) return
      const t = target(id)
      if (!('href' in t)) return
      // The frame on screen, kept for the workspace (Universal Playhead).
      if (c.assetType === 'video') carryPicture(id === 'cut-list' ? 'sync' : id, c.assetId)
      flushPlayhead(playheadKey(c.assetId, c.versionId))
      const back = reviewHref(c.projectId, c.assetId, c.versionId, panel)
      rememberReturn({ ...returnContext(c), href: back })
      // This entry becomes the way back (the router follows a native replace).
      window.history.replaceState(window.history.state, '', (process.env.NEXT_PUBLIC_BASE_PATH || '') + back)
      if (row && (id === 'vfx' || id === 'cue-sheet' || id === 'adr' || id === 'opticals')) {
        const [path, query] = t.href.split('?')
        const params = new URLSearchParams(query)
        params.set('focusRow', row)
        params.set('focusVersion', c.versionId)
        router.push(path + '?' + params.toString())
      } else router.push(t.href)
    },
    [router, target, ctx, panel],
  )
  return React.useMemo(() => (ctx ? { target, open, prefetch: (href: string) => router.prefetch(href) } : null), [ctx, target, open, router])
}

export function ReviewToolsProvider({ value, children }: { value: ReviewTools | null; children: React.ReactNode }) {
  return <ReviewToolsContext.Provider value={value}>{children}</ReviewToolsContext.Provider>
}

/** Tools ▾: the workspaces in three sections; one that can't open for this
 *  version is there, greyed, saying why. */
export function ToolsMenu({ tools }: { tools: ReviewTools }) {
  const sections = ['Editorial', 'Sound & Dialogue', 'Tracking'] as const
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          data-testid="tools-menu"
          aria-label="Tools"
          title="Editorial tools at this frame"
          className={cn(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md text-xs font-medium text-text-secondary outline-none transition-colors',
            'hover:bg-bg-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-bg-hover data-[state=open]:text-text-primary',
            // Words while there's room; the icon alone on a narrower window.
            'w-8 justify-center min-[1100px]:w-auto min-[1100px]:px-2.5',
          )}
        >
          <Wrench aria-hidden className="h-3.5 w-3.5" />
          <span className="hidden min-[1100px]:inline">Tools</span>
          <ChevronDown aria-hidden className="hidden h-3 w-3 opacity-70 min-[1100px]:inline" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className={cn(menuContentClass, 'max-h-[calc(100vh-5rem)] w-64 overflow-y-auto')}
        >
          {sections.map((section, i) => (
            <DropdownMenu.Group key={section}>
              {i > 0 && <DropdownMenu.Separator className="my-1.5 h-px bg-border" />}
              <DropdownMenu.Label className={menuLabelClass}>{section}</DropdownMenu.Label>
              {TOOLS.filter((t) => t.section === section).map((t) => {
                const target = tools.target(t.id)
                const why = 'disabled' in target ? target.disabled : null
                return (
                  <DropdownMenu.Item
                    key={t.id}
                    disabled={why !== null}
                    onSelect={() => tools.open(t.id)}
                    className={cn(menuItemClass, 'items-start')}
                    data-tool={t.id}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span>{t.label}</span>
                      {why && <span className="text-2xs text-text-tertiary">{why}</span>}
                    </span>
                  </DropdownMenu.Item>
                )
              })}
            </DropdownMenu.Group>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/** A viewer panel's header button: its full workspace, at this frame. */
export function OpenWorkspaceButton({ tool }: { tool: ToolId }) {
  const tools = useReviewTools()
  if (!tools) return null
  const target = tools.target(tool)
  const why = 'disabled' in target ? target.disabled : null
  const warm = () => { if ('href' in target) tools.prefetch?.(target.href) }
  return (
    <button
      type="button"
      data-testid={`open-workspace-${tool}`}
      aria-label="Open full workspace"
      title={why ? `Open full workspace: ${why}` : 'Open full workspace'}
      aria-disabled={why !== null}
      onPointerEnter={warm}
      onFocus={warm}
      onClick={() => {
        if (!why) tools.open(tool)
      }}
      className={cn(
        'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-tertiary outline-none transition-colors',
        'focus-visible:ring-2 focus-visible:ring-accent',
        why ? 'cursor-not-allowed opacity-40' : 'hover:bg-bg-hover hover:text-text-primary',
      )}
    >
      <Maximize2 aria-hidden className="h-3.5 w-3.5" />
    </button>
  )
}
