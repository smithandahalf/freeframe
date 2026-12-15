'use client'

/**
 * The project sidebar's Tools (fork): the editorial tools in one place,
 * the newest cut's VFX list and cue sheet, titles and credits, scripts,
 * and tracker links with the change history.
 */
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { ChevronDown, Clapperboard, FileText, Link2, ListOrdered, Mic, Music, Sparkles, ScanEye } from 'lucide-react'
import { api } from '@/lib/api'
import { useEditHistory } from '@/lib/edit-history'
import { cn } from '@/lib/utils'

const KEY = 'ff:project-tools-open'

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
  const cuts = useEditHistory(projectId)
  const latest = cuts?.[0]
  const { data: scripts } = useSWR<{ id: string }[]>(`/projects/${projectId}/screenplays`, (k: string) => api.get<{ id: string }[]>(k), {
    revalidateOnFocus: false,
  })
  const base = `/projects/${projectId}`
  const items: { href: string | null; label: string; hint?: string; icon: React.ElementType; show?: boolean }[] = [
    {
      href: latest ? `${base}/assets/${latest.asset_id}/vfx` : null,
      label: 'VFX tracker',
      hint: latest ? latest.asset_name : 'Import an AAF on a cut first',
      icon: Sparkles,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/cue-sheet` : null,
      label: 'Music cue sheet',
      hint: latest ? latest.asset_name : 'Import an AAF on a cut first',
      icon: Music,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/continuity` : null,
      label: 'Continuity',
      hint: latest ? latest.asset_name : 'Import an AAF on a cut first',
      icon: ListOrdered,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/adr` : null,
      label: 'ADR list',
      hint: latest ? latest.asset_name : 'Import an AAF on a cut first',
      icon: Mic,
    },
    {
      href: latest ? `${base}/assets/${latest.asset_id}/conform` : null,
      label: 'Conform check',
      hint: latest ? latest.asset_name : 'Import an AAF on a cut first',
      icon: ScanEye,
    },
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
