'use client'

/**
 * The project sidebar's Tools (fork): the editorial tools in one place,
 * the newest cut's VFX list and cue sheet, titles and credits, scripts,
 * and tracker links with the change history.
 */
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { Captions, Check, ChevronDown, Clapperboard, FileText, Film, GitCompareArrows, Link2, ListOrdered, Mic, Music, ScanEye, ScanLine, Sparkles, Timer, Layers } from 'lucide-react'
import { api } from '@/lib/api'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { cn } from '@/lib/utils'

const KEY = 'ff:project-tools-open'

type CurrentCut = {
  asset_id: string | null
  asset_name: string | null
  pinned: boolean
  cuts: { asset_id: string; asset_name: string; newest_version_at: string | null; version_number: number | null }[]
}

export function ProjectToolsSection({ projectId, canEdit, menu = false }: { projectId: string; canEdit: boolean; menu?: boolean }) {
  const [expanded, setExpanded] = React.useState(() => {
    try {
      return localStorage.getItem(KEY) !== '0'
    } catch {
      return true
    }
  })
  const toggle = () => {
    const next = !expanded
    setExpanded(next)
    try {
      localStorage.setItem(KEY, next ? '1' : '0')
    } catch {
      // not remembered
    }
  }
  // The cut the trackers open (fork): chosen here, else the newest one.
  const { data: cut, mutate: mutateCut } = useSWR<CurrentCut>(`/projects/${projectId}/current-cut`, (k: string) => api.get<CurrentCut>(k), {
    revalidateOnFocus: false,
  })
  const latest = cut?.asset_id ? { asset_id: cut.asset_id, asset_name: cut.asset_name ?? '' } : null
  const { data: scripts } = useSWR<{ id: string }[]>(`/projects/${projectId}/screenplays`, (k: string) => api.get<{ id: string }[]>(k), {
    revalidateOnFocus: false,
  })
  const base = `/projects/${projectId}`
  const items: { href: string | null; label: string; hint?: string; icon: React.ElementType; show?: boolean }[] = [
    {
      href: latest ? `${base}/assets/${latest.asset_id}/vfx` : null,
      label: 'VFX tracker',
      hint: latest ? undefined : 'Import an AAF on a cut first',
      icon: Sparkles,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/cue-sheet` : null,
      label: 'Music cue sheet',
      hint: latest ? undefined : 'Import an AAF on a cut first',
      icon: Music,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/continuity` : null,
      label: 'Continuity',
      hint: latest ? undefined : 'Import an AAF on a cut first',
      icon: ListOrdered,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/adr` : null,
      label: 'ADR list',
      hint: latest ? undefined : 'Import an AAF on a cut first',
      icon: Mic,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/changes` : null,
      label: 'Picture changes',
      hint: latest ? undefined : 'Import an AAF on a cut first',
      icon: GitCompareArrows,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/conform` : null,
      label: 'Conform check',
      hint: latest ? undefined : 'Import an AAF on a cut first',
      icon: ScanEye,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/sync` : null,
      label: 'Cut list',
      hint: latest ? undefined : 'Import an AAF on a cut first',
      icon: ScanLine,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/sync?view=opticals` : null,
      label: 'Opticals',
      hint: latest ? undefined : 'Import an AAF on a cut first',
      icon: Layers,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/transcript` : null,
      label: 'Transcript',
      hint: latest ? undefined : 'Import an AAF on a cut first',
      icon: Captions,
    },
    { href: `${base}/running-times`, label: 'Running times', icon: Timer },
    { href: `${base}/titles`, label: 'Titles & credits', icon: Clapperboard },
    { href: `${base}/scripts`, label: scripts?.length ? `Scripts (${scripts.length})` : 'Scripts', icon: FileText },
    { href: `${base}/tracker-links`, label: 'Tracker links & history', icon: Link2, show: canEdit },
  ]
  const open = menu || expanded
  return (
    <div className={cn(menu ? 'p-1' : 'px-3 py-2 border-t border-border')}>
      {!menu && <div className="w-full flex items-center justify-between px-2 mb-1">
        <button type="button" onClick={toggle} className="text-2xs font-semibold text-text-tertiary uppercase tracking-wider">
          Tools
        </button>
        <button
          type="button"
          onClick={toggle}
          className="text-text-tertiary hover:text-text-primary transition-colors"
          aria-label={expanded ? 'Collapse tools' : 'Expand tools'}
        >
          <ChevronDown className={cn('h-3 w-3 transition-transform', !expanded && '-rotate-90')} />
        </button>
      </div>}
      {open && (
        <div className="space-y-0.5">
          {cut && cut.cuts.length > 0 && (
            <CutPicker
              cut={cut}
              canEdit={canEdit}
              onPick={async (id) => {
                await mutateCut(await api.put<CurrentCut>(`/projects/${projectId}/current-cut`, { asset_id: id }), { revalidate: false })
              }}
            />
          )}
          {items
            .filter((i) => i.show !== false)
            .map((i) => {
              const Icon = i.icon
              const body = (
                <>
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{i.label}</span>
                    {i.hint && <span className="block truncate text-[11px] text-text-tertiary">{i.hint}</span>}
                  </span>
                </>
              )
              const cls = cn(
                'w-full flex items-center gap-2 px-2 rounded text-sm transition-colors',
                menu ? 'py-2.5' : 'py-1.5',
                'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
              )
              return i.href ? (
                <Link key={i.label} href={i.href} className={cls}>
                  {body}
                </Link>
              ) : (
                <div key={i.label} className={cn(cls, 'cursor-default opacity-60 hover:bg-transparent hover:text-text-secondary')} title={i.hint}>
                  {body}
                </div>
              )
            })}
        </div>
      )}
    </div>
  )
}

/** Which cut the trackers open (fork): the newest version's cut unless one
 *  is picked. Editors pick; everyone sees which it is. */
function CutPicker({ cut, canEdit, onPick }: { cut: CurrentCut; canEdit: boolean; onPick: (id: string | null) => Promise<void> }) {
  const label = (
    <>
      <Film className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">{cut.asset_name || 'No cut'}</span>
      <span className="shrink-0 text-[10px] text-text-tertiary">{cut.pinned ? 'set' : 'newest'}</span>
      {canEdit && cut.cuts.length > 1 && <ChevronDown className="h-3 w-3 shrink-0" />}
    </>
  )
  const cls = 'flex w-full items-center gap-2 rounded px-2 py-1 text-xs text-text-tertiary'
  // One cut: nothing to choose between.
  if (!canEdit || cut.cuts.length < 2) return <div className={cls} title="The cut the trackers open">{label}</div>
  const item = 'flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] text-text-secondary outline-none hover:bg-bg-hover hover:text-text-primary'
  const newest = cut.cuts[0]?.asset_id
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className={cn(cls, 'hover:bg-bg-hover hover:text-text-primary')} title="The cut the trackers open">
        {label}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} className="z-50 max-h-80 min-w-[16rem] overflow-y-auto rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
          <p className="px-2.5 pb-1 pt-1 text-[11px] text-text-tertiary">
            The newest follows each new cut by itself; any other stays until you change it.
          </p>
          {cut.cuts.map((c) => {
            const isNewest = c.asset_id === newest
            const on = cut.pinned ? cut.asset_id === c.asset_id : isNewest
            return (
              // Picking the newest means "follow the newest", not "keep this one".
              <DropdownMenu.Item key={c.asset_id} onSelect={() => void onPick(isNewest ? null : c.asset_id)} className={item}>
                <span className="w-3.5">{on && <Check className="h-3.5 w-3.5" />}</span>
                <span className="min-w-0 flex-1 truncate">{c.asset_name}</span>
                <span className="text-[11px] text-text-tertiary">
                  {isNewest ? 'newest' : c.version_number != null ? `v${c.version_number}` : ''}
                </span>
              </DropdownMenu.Item>
            )
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
