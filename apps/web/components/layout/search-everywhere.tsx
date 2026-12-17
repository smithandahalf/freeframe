'use client'

/**
 * Search everywhere (fork): ⌘K (or Ctrl-K) in a project opens one box across
 * its cuts: names, clip names, VFX labels, music cues, words said, continuity
 * scenes, comments, and the sound effects library. ↑/↓ and Enter, or a
 * click, go straight to the moment (the viewer at that time, the cue sheet,
 * the VFX list, the sound).
 */
import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as navigation from 'next/navigation'
import { AudioLines, Clapperboard, Film, Loader2, MessageSquare, Music, Quote, Search, Sparkles, Type } from 'lucide-react'
import { api } from '@/lib/api'
import { useRouteProjectId } from '@/lib/shared-uploads'
import { cn } from '@/lib/utils'

interface Hit {
  kind: 'asset' | 'clip' | 'vfx' | 'cue' | 'said' | 'scene' | 'comment' | 'sound'
  title: string
  detail: string
  asset_id: string | null
  asset_name: string | null
  t: number | null
  comment_id?: string
  version_id?: string
  sound_id?: string
}

const KIND: Record<Hit['kind'], { label: string; icon: React.ComponentType<{ className?: string }> }> = {
  asset: { label: 'Cuts and files', icon: Film },
  clip: { label: 'Clips in the AAF', icon: Clapperboard },
  vfx: { label: 'VFX', icon: Sparkles },
  cue: { label: 'Music cues', icon: Music },
  said: { label: 'Said in the cut', icon: Quote },
  scene: { label: 'Continuity', icon: Type },
  comment: { label: 'Comments', icon: MessageSquare },
  sound: { label: 'Sound effects', icon: AudioLines },
}

function clock(t: number): string {
  const s = Math.max(0, Math.floor(t))
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`
}

export function hrefFor(projectId: string, h: Hit): string {
  const cut = h.asset_id ? `/projects/${projectId}/assets/${h.asset_id}` : ''
  switch (h.kind) {
    case 'sound':
      return `/sfx?q=${encodeURIComponent(h.title)}`
    case 'cue':
      return `${cut}/cue-sheet`
    case 'vfx':
      return h.t !== null ? `${cut}?t=${h.t}` : `${cut}/vfx`
    case 'scene':
      return `${cut}/continuity`
    case 'comment':
      return h.comment_id ? `${cut}?commentId=${h.comment_id}` : cut
    case 'asset':
      return cut
    default:
      return h.t !== null ? `${cut}?t=${h.t}` : cut
  }
}

export function SearchEverywhere() {
  const projectId = useRouteProjectId()
  let router: { push: (href: string) => void } | null = null
  try {
    router = navigation.useRouter()
  } catch {
    router = null
  }
  const [open, setOpen] = React.useState(false)
  const [q, setQ] = React.useState('')
  const [hits, setHits] = React.useState<Hit[]>([])
  const [busy, setBusy] = React.useState(false)
  const [at, setAt] = React.useState(0)
  const listRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    if (!projectId) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((v) => !v)
      }
    }
    // The header's Search button opens it too: a phone has no ⌘K.
    const onAsk = () => setOpen(true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('ff:search-everywhere', onAsk)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('ff:search-everywhere', onAsk)
    }
  }, [projectId])

  // Search as you type, a moment after the last key.
  React.useEffect(() => {
    if (!open || !projectId) return
    const term = q.trim()
    if (term.length < 2) return
    let live = true
    const timer = setTimeout(() => {
      setBusy(true)
      api
        .get<{ results: Hit[] }>(`/projects/${projectId}/search/everything?q=${encodeURIComponent(term)}`)
        .then((r) => {
          if (!live) return
          setHits(r.results ?? [])
          setAt(0)
        })
        .catch(() => live && setHits([]))
        .finally(() => live && setBusy(false))
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [q, open, projectId])

  if (!projectId) return null
  const shown = q.trim().length >= 2 ? hits : []
  const go = (h: Hit | undefined) => {
    if (!h || !router) return
    setOpen(false)
    router.push(hrefFor(projectId, h))
  }
  // Grouped by kind, in the order above.
  const order = Object.keys(KIND) as Hit['kind'][]
  const flat = order.flatMap((k) => shown.filter((h) => h.kind === k))

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/50" />
        <Dialog.Content
          className="fixed left-1/2 top-[12vh] z-[60] flex max-h-[72vh] w-[min(680px,94vw)] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-border bg-bg-elevated shadow-2xl"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setAt((i) => Math.min(flat.length - 1, i + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setAt((i) => Math.max(0, i - 1))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              go(flat[at])
            }
          }}
        >
          <Dialog.Title className="sr-only">Search this project</Dialog.Title>
          <div className="flex items-center gap-2 border-b border-border px-4 py-3">
            <Search className="h-4 w-4 shrink-0 text-text-tertiary" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search clips, VFX, cues, dialogue, scenes, comments, sounds…"
              className="min-w-0 flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-tertiary"
            />
            {busy && <Loader2 className="h-4 w-4 animate-spin text-text-tertiary" />}
            <kbd className="rounded bg-bg-tertiary px-1.5 py-0.5 text-[10px] text-text-tertiary">esc</kbd>
          </div>
          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-1">
            {q.trim().length < 2 ? (
              <p className="px-4 py-6 text-center text-xs text-text-tertiary">Type at least two letters. ↑/↓ and Enter to go.</p>
            ) : !busy && flat.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-text-tertiary">Nothing found for “{q.trim()}”.</p>
            ) : (
              order.map((k) => {
                const group = flat.filter((h) => h.kind === k)
                if (!group.length) return null
                const Icon = KIND[k].icon
                return (
                  <div key={k} className="pb-1">
                    <p className="px-4 pb-1 pt-2 text-[10px] uppercase tracking-wide text-text-tertiary">{KIND[k].label}</p>
                    {group.map((h) => {
                      const i = flat.indexOf(h)
                      return (
                        <button
                          key={`${k}-${i}`}
                          type="button"
                          ref={(el) => {
                            if (el && i === at) el.scrollIntoView({ block: 'nearest' })
                          }}
                          onMouseMove={() => setAt(i)}
                          onClick={() => go(h)}
                          className={cn('flex w-full items-center gap-3 px-4 py-1.5 text-left text-sm', i === at ? 'bg-accent-muted' : '')}
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0 text-text-tertiary" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-text-primary">{h.title}</span>
                            {(h.detail || h.asset_name) && (
                              <span className="block truncate text-[11px] text-text-tertiary">
                                {[h.kind !== 'asset' ? h.asset_name : null, h.detail].filter(Boolean).join(' · ')}
                              </span>
                            )}
                          </span>
                          {h.t !== null && <span className="shrink-0 font-mono text-[11px] text-text-tertiary">{clock(h.t)}</span>}
                        </button>
                      )
                    })}
                  </div>
                )
              })
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
