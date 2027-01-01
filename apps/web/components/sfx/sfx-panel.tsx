'use client'

import { SessionList } from '@/components/editorial/session-list'

/**
 * Sound effects (fork), as a panel (the full page, or a floating window): a Soundly-style browser for the library folder on the
 * server. Search by what the files say, preview with a waveform, select part
 * of a sound, and drag it (or all of it) out of Chrome onto the desktop or
 * into an Avid bin.
 */
import { visiblePicks } from '@/lib/tool-search'
import * as React from 'react'
import useSWR from 'swr'
import useSWRInfinite from 'swr/infinite'
import {
  AudioLines, ChevronDown, ChevronRight, Copy, Download, FolderOpen, GripVertical, Pause, Play, RefreshCw, Repeat, Search, Star, X, Volume2, VolumeX, Scissors, Square, ListMusic, Plus, Sparkles,
} from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { useBreadcrumbStore } from '@/stores/breadcrumb-store'
import { apiHref, fileHref, fileName, format, length, macRoot, setMacRoot, type SfxCollection, type SfxItem, type SfxStatus } from '@/lib/sfx'
import { cn } from '@/lib/utils'
import { DockButton } from '@/components/dock/dock-button'
import { armDrag, armDragMany, nativeDrag, prepareDrag, pressed } from '@/lib/mac-app'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { downloadAuthed } from '@/lib/tracker-export'
import { useRemembered } from '@/lib/use-remembered'

type Page = { total: number; items: SfxItem[] }
const PAGE = 100

// Formats a browser may play as they are (Safari: AIFF and CAF). Where it
// can, the original is sent; otherwise the server sends a WAV of it.
const NATIVE: Record<string, string> = { aif: 'audio/aiff', aiff: 'audio/aiff', aifc: 'audio/aiff', caf: 'audio/x-caf', w64: 'audio/x-w64' }
// Very long converted sounds (hours of AIFF) are streamed as they're
// converted, from wherever you click, rather than copied whole first.
const STREAM_OVER = 500 * 1024 * 1024
function streamed(ext: string, size: number, a: HTMLAudioElement): boolean {
  const e = (ext || '').toLowerCase()
  if (!(e in NATIVE) || size <= STREAM_OVER) return false
  return !a.canPlayType(NATIVE[e])
}
type Ref<T> = { current: T }
function clock(offset: Ref<number>, a: HTMLAudioElement): number {
  return offset.current + a.currentTime
}
function seekTo(offset: Ref<number>, stream: Ref<boolean>, url: string, a: HTMLAudioElement, t: number) {
  if (!stream.current) {
    a.currentTime = t
    return
  }
  offset.current = t
  a.src = apiHref(`${url}&t=${t.toFixed(3)}`)
}
function playUrl(audio: string, ext: string, a: HTMLAudioElement): string {
  const mime = NATIVE[(ext || '').toLowerCase()]
  return mime && a.canPlayType(mime) ? `${audio}&raw=1` : audio
}

export function SfxPanel({ compact = false, initialQuery = '' }: {
  /** A small floating window: filters in a row, keys only while it has focus. */
  compact?: boolean
  /** Start with this search (fork): from Search everywhere's ?q=. */
  initialQuery?: string
}) {
  const rootRef = React.useRef<HTMLDivElement>(null)
  const [q, setQ] = React.useState(initialQuery)
  const [query, setQuery] = React.useState(initialQuery)
  const [library, setLibrary] = React.useState<string | null>(null)
  const [category, setCategory] = React.useState<string | null>(null)
  const [favorites, setFavorites] = React.useState(false)
  const [collection, setCollection] = React.useState<string | null>(null)
  const [like, setLike] = React.useState<SfxItem | null>(null)
  // Several picked (⌘/Shift-click): add them to a collection, zip them, drag them.
  const [selection, setPicked] = React.useState<string[]>([])
  const [sort, setSort] = React.useState<'best' | 'name' | 'length' | 'newest'>('best')
  const [current, setCurrent] = React.useState<SfxItem | null>(null)
  // The sound a double-click asked to play, and how many times (fork).
  const [playFor, setPlayFor] = React.useState<{ id: string; n: number } | null>(null)
  // Sidebar lists folded away (fork), remembered per browser.
  const [libsOpen, setLibsOpen] = useRemembered('ff-sfx-libraries-open', true)
  const [catsOpen, setCatsOpen] = useRemembered('ff-sfx-categories-open', true)

  const { data: status, mutate: mutateStatus } = useSWR<SfxStatus>('/sfx/status', (k: string) => api.get<SfxStatus>(k), {
    refreshInterval: (s) =>
      ['running', 'queued', 'stopping'].includes(s?.scan?.state ?? '') || ['running', 'queued', 'stopping'].includes(s?.describe?.state ?? '')
        ? 2000
        : 0,
  })
  const { data: collections, mutate: mutateCollections } = useSWR<SfxCollection[]>('/sfx/collections', (k: string) => api.get<SfxCollection[]>(k))

  // The top bar's path on the full page (fork): Sound effects › where you are.
  const setExtraCrumbs = useBreadcrumbStore((s) => s.setExtraCrumbs)
  const here = like
    ? `More like ${like.name}`
    : collection
      ? collections?.find((c) => c.id === collection)?.name ?? 'Collection'
      : favorites
        ? 'Favourites'
        : library
          ? [status?.libraries.find((l) => l.key === library)?.name ?? library, category].filter(Boolean).join(' › ')
          : category
  const crumbs = [here, query ? `“${query}”` : null].filter((x): x is string => !!x).join(' › ')
  React.useEffect(() => {
    if (compact) return
    setExtraCrumbs(crumbs ? [{ label: crumbs }] : [])
    return () => setExtraCrumbs([])
  }, [compact, crumbs, setExtraCrumbs])
  const newCollection = async (fileIds: string[] = []) => {
    const name = window.prompt('Name the collection', 'New collection')
    if (!name?.trim()) return null
    const c = await api.post<SfxCollection>('/sfx/collections', { name: name.trim() })
    if (fileIds.length) await api.post(`/sfx/collections/${c.id}/items`, { file_ids: fileIds })
    void mutateCollections()
    return c
  }
  const addTo = async (collectionId: string, fileIds: string[]) => {
    await api.post(`/sfx/collections/${collectionId}/items`, { file_ids: fileIds })
    void mutateCollections()
  }
  const removeFrom = async (fileId: string) => {
    if (!collection) return
    await api.delete(`/sfx/collections/${collection}/items/${fileId}`)
    void mutate()
    void mutateCollections()
  }
  const pickRow = (it: SfxItem, e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey) {
      const base = picked.length ? picked : current && current.id !== it.id && items.some(x=>x.id===current.id) ? [current.id] : []
      setPicked(base.includes(it.id) ? base.filter(id=>id!==it.id) : [...base,it.id])
      return
    }
    if (e.shiftKey && current) {
      const a = items.findIndex((x) => x.id === current.id)
      const b = items.findIndex((x) => x.id === it.id)
      if (a >= 0 && b >= 0) {
        setPicked(items.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.id))
        return
      }
    }
    setPicked([])
    setCurrent(it)
  }
  const showAll = () => {
    setLibrary(null)
    setFavorites(false)
    setCollection(null)
    setLike(null)
  }

  const params = (offset: number) => {
    const p = new URLSearchParams({ q: query, sort, limit: String(PAGE), offset: String(offset) })
    if (library !== null) p.set('library', library)
    if (category) p.set('category', category)
    if (favorites) p.set('favorites', 'true')
    if (collection) p.set('collection', collection)
    if (like) {
      p.set('like', like.id)
      p.set('q', '')
    }
    return `/sfx/search?${p}`
  }
  const { data: pages, size, setSize, isLoading, mutate } = useSWRInfinite<Page>(
    (i, prev: Page | null) => (prev && prev.items.length < PAGE ? null : params(i * PAGE)),
    (k: string) => api.get<Page>(k),
    { revalidateOnFocus: false },
  )
  const items = (pages ?? []).flatMap((p) => p.items ?? [])
  const total = pages?.[0]?.total ?? 0
  const picked = selection.length ? visiblePicks(items,selection) : []
  const scopeKey = params(0)
  const [selectionScope,setSelectionScope] = React.useState(scopeKey)
  if (selectionScope !== scopeKey) {
    setSelectionScope(scopeKey)
    setPicked([])
  }
  const pickedItems = items.filter((x) => picked.includes(x.id))
  // When Claude finishes describing, the list shows the new words.
  const describing = status?.describe?.state
  const wasDescribing = React.useRef(describing)
  React.useEffect(() => {
    if (wasDescribing.current === 'running' && (describing === 'done' || describing === 'stopped')) void mutate()
    wasDescribing.current = describing
  }, [describing, mutate])
  // Claude describes some or all of the untagged sounds (fork).
  const describeSounds = async (body: { ids?: string[]; limit?: number; everything?: boolean }) => {
    try {
      await api.post('/sfx/describe', body)
    } catch (e) {
      window.alert(e instanceof ApiError ? e.detail : "Couldn't start")
    } finally {
      void mutateStatus()
    }
  }

  // Scrolling down past the end loads more, like Show more (fork). The button
  // stays for keyboards; a page already asked for isn't asked for again.
  const listRef = React.useRef<HTMLDivElement>(null)
  const moreRef = React.useRef<HTMLButtonElement>(null)
  const hasMore = items.length < total
  const fetching = size > (pages?.length ?? 0)
  const loadMore = React.useCallback(() => {
    if (hasMore && !fetching && !isLoading) void setSize(size + 1)
  }, [hasMore, fetching, isLoading, setSize, size])
  React.useEffect(() => {
    const el = moreRef.current
    if (!el || !listRef.current) return
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && loadMore(), {
      root: listRef.current,
      rootMargin: '0px 0px 400px 0px',
    })
    io.observe(el)
    return () => io.disconnect()
  }, [loadMore])

  // Search as you type, a moment after the last key.
  const typing = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const onType = (v: string) => {
    setLike(null)
    setPicked([])
    setQ(v)
    if (typing.current) clearTimeout(typing.current)
    typing.current = setTimeout(() => setQuery(v.trim()), 250)
  }

  const move = (by: number) => {
    if (!items.length) return
    const i = current ? items.findIndex((x) => x.id === current.id) : -1
    const next = items[Math.max(0, Math.min(items.length - 1, i + by))]
    if (!next) return
    setCurrent(next)
    // Keep the chosen sound in view as the arrows move through the list,
    // and load the next page when they reach the end of what's loaded.
    requestAnimationFrame(() => {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-sfx-row="${next.id}"]`)
      row?.scrollIntoView({ block: 'nearest' })
    })
    if (by > 0 && items.length - 1 - items.indexOf(next) < 5) loadMore()
  }

  const toggleFavorite = async (item: SfxItem) => {
    const on = !item.favorite
    await (on ? api.post(`/sfx/files/${item.id}/favorite`, {}) : api.delete(`/sfx/files/${item.id}/favorite`))
    if (current?.id === item.id) setCurrent({ ...item, favorite: on })
    void mutate()
  }

  // Sounds into favourites or a collection (fork): from the list's own
  // right-click menu, or dropped on them in the sidebar.
  const favoriteIds = async (ids: string[], on = true) => {
    await Promise.all(ids.map((id) => (on ? api.post(`/sfx/files/${id}/favorite`, {}) : api.delete(`/sfx/files/${id}/favorite`))))
    if (current && ids.includes(current.id)) setCurrent({ ...current, favorite: on })
    void mutate()
  }
  const dropInto = (target: string, ids: string[]) => {
    if (!ids.length) return
    if (target === 'fav') void favoriteIds(ids)
    else void addTo(target, ids)
  }
  /** The sounds a right-click or a drag acts on: the picked ones when this
   *  is among them, else just this. */
  const actOn = (it: SfxItem) => (picked.length > 1 && picked.includes(it.id) ? pickedItems : [it])
  // The Mac app asks the page what's under the mouse the moment it's pressed
  // (so a drag catches at once, even from a window that wasn't in front),
  // and where a sound dragged inside the window was let go.
  const latest = React.useRef({ items, picked, pickedItems, dropInto })
  React.useEffect(() => {
    latest.current = { items, picked, pickedItems, dropInto }
  })
  React.useEffect(() => {
    const w = window as unknown as {
      __ffArmAt?: (x: number, y: number) => boolean
      __ffDropAt?: (x: number, y: number, ids: string[]) => boolean
    }
    w.__ffArmAt = (x, y) => {
      const el = document.elementFromPoint(x, y)?.closest('[data-sfx-row]')
      const it = el && latest.current.items.find((i) => i.id === el.getAttribute('data-sfx-row'))
      if (!el || !it) return false
      const { picked: p, pickedItems: many } = latest.current
      if (p.length > 1 && p.includes(it.id)) armDragMany(many, { el, x, y })
      else armDrag(it, undefined, { el, x, y })
      return true
    }
    w.__ffDropAt = (x, y, ids) => {
      const el = document.elementFromPoint(x, y)?.closest('[data-sfx-drop]')
      const target = el?.getAttribute('data-sfx-drop')
      if (!target) return false
      latest.current.dropInto(target, ids)
      return true
    }
    return () => {
      delete w.__ffArmAt
      delete w.__ffDropAt
    }
  }, [])

  const scanning = status?.scan?.state === 'running' || status?.scan?.state === 'queued'
  // New sounds show up in the list as the library is read.
  const count = status?.count ?? 0
  React.useEffect(() => {
    if (count) void mutate()
  }, [count, mutate])

  return (
    <div ref={rootRef} className={cn('flex flex-col bg-bg-primary', compact ? 'h-full w-full' : 'absolute inset-0')}>
      <div className="flex min-h-0 flex-1">
        {/* Libraries and categories */}
        <aside className={cn('hidden w-60 shrink-0 overflow-y-auto border-r border-border px-3 py-4', !compact && 'md:block')}>
          <div className="mb-3 flex items-center gap-2 px-1">
            <AudioLines className="h-5 w-5 text-accent" />
            <h1 className="text-sm font-semibold text-text-primary">Sound effects</h1>
          </div>
          <Facet on={library === null && !favorites && !collection && !like} onClick={showAll} count={status?.count}>
            All sounds
          </Facet>
          <Facet on={favorites} drop="fav" onDropIds={dropInto} onClick={() => { setCollection(null); setFavorites((v) => !v) }}>
            <Star className="mr-1.5 inline h-3.5 w-3.5 text-amber-300" />Favourites
          </Facet>
          <div className="mb-1 mt-4 flex items-center px-2">
            <p className="flex-1 text-[11px] uppercase tracking-wide text-text-tertiary">Collections</p>
            <button type="button" onClick={() => void newCollection()} title="New collection" className="rounded p-0.5 text-text-tertiary hover:bg-bg-hover hover:text-text-primary">
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
          {(collections ?? []).map((c) => (
            <Facet
              key={c.id}
              on={collection === c.id}
              drop={c.id}
              onDropIds={dropInto}
              onClick={() => { setFavorites(false); setLike(null); setCollection(collection === c.id ? null : c.id) }}
              count={c.count}
            >
              <ListMusic className="mr-1.5 inline h-3.5 w-3.5 text-text-tertiary" />
              {c.name}
              {c.shared && <span className="ml-1 text-[10px] text-text-tertiary">shared</span>}
            </Facet>
          ))}
          {!collections?.length && <p className="px-2 text-[11px] text-text-tertiary">Playlists of sounds for a scene or a reel. + makes one.</p>}
          {!!status?.libraries.length && (
            <button type="button" onClick={() => setLibsOpen(!libsOpen)} aria-expanded={libsOpen}
              className="mb-1 mt-4 flex w-full items-center gap-1 px-2 text-left text-[11px] uppercase tracking-wide text-text-tertiary hover:text-text-primary">
              {libsOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              <span className="flex-1">Libraries</span>
              {!libsOpen && <span className="normal-case">{status.libraries.length}</span>}
            </button>
          )}
          {(libsOpen || !!library) && status?.libraries.filter((l) => libsOpen || l.key === library).map((l) => (
            <Facet key={l.key} on={library === l.key} onClick={() => setLibrary(library === l.key ? null : l.key)} count={l.count}>
              {l.name}
            </Facet>
          ))}
          {!!status?.categories.length && (
            <button type="button" onClick={() => setCatsOpen(!catsOpen)} aria-expanded={catsOpen}
              className="mb-1 mt-4 flex w-full items-center gap-1 px-2 text-left text-[11px] uppercase tracking-wide text-text-tertiary hover:text-text-primary">
              {catsOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              <span className="flex-1">Categories</span>
              {!catsOpen && <span className="normal-case">{status.categories.length}</span>}
            </button>
          )}
          {status?.categories.filter((c) => catsOpen || c.name === category).map((c) =>
            status.can_scan ? (
              // Right-click: take a category off (fork), say one a file name
              // or its metadata gave that isn't one.
              <ContextMenu.Root key={c.name}>
                <ContextMenu.Trigger asChild>
                  <div>
                    <Facet on={category === c.name} onClick={() => setCategory(category === c.name ? null : c.name)} count={c.count}>
                      {c.name}
                    </Facet>
                  </div>
                </ContextMenu.Trigger>
                <ContextMenu.Portal>
                  <ContextMenu.Content className="z-50 min-w-[15rem] rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
                    <ContextMenu.Label className="px-2.5 py-1 text-[11px] text-text-tertiary">
                      {c.name} · {c.count.toLocaleString()} sounds
                    </ContextMenu.Label>
                    {[false, true].map((redescribe) => (
                      <ContextMenu.Item
                        key={String(redescribe)}
                        className="flex cursor-default items-center gap-2 rounded px-2.5 py-1.5 text-[13px] text-text-secondary outline-none data-[highlighted]:bg-bg-hover data-[highlighted]:text-text-primary"
                        onSelect={async () => {
                          try {
                            await api.post('/sfx/categories/remove', { name: c.name, redescribe })
                          } catch (e) {
                            window.alert(e instanceof ApiError ? e.detail : "Couldn't remove it")
                          }
                          if (category === c.name) setCategory(null)
                          void mutateStatus()
                          void mutate()
                        }}
                      >
                        {redescribe ? <Sparkles className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
                        {redescribe ? 'Remove, and let Claude categorise them' : 'Remove this category'}
                      </ContextMenu.Item>
                    ))}
                  </ContextMenu.Content>
                </ContextMenu.Portal>
              </ContextMenu.Root>
            ) : (
              <Facet key={c.name} on={category === c.name} onClick={() => setCategory(category === c.name ? null : c.name)} count={c.count}>
                {c.name}
              </Facet>
            ),
          )}
          {status?.can_scan && (
            <div className="mt-5 border-t border-border px-1 pt-3">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!status.mounted}
                  title={scanning ? 'Start reading again (what’s been read already is kept)' : undefined}
                  onClick={async () => {
                    try {
                      await api.post('/sfx/scan', {})
                    } finally {
                      void mutateStatus()
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-bg-hover disabled:opacity-50"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', scanning && 'animate-spin')} /> {scanning ? 'Restart scan' : 'Rescan library'}
                </button>
                {(scanning || status.scan?.state === 'stopping') && (
                  <button
                    type="button"
                    disabled={status.scan?.state === 'stopping'}
                    title="Stop reading the library; sounds read so far stay"
                    onClick={async () => {
                      try {
                        await api.post('/sfx/scan/stop', {})
                      } finally {
                        void mutateStatus()
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-bg-hover disabled:opacity-50"
                  >
                    <Square className="h-3 w-3" /> {status.scan?.state === 'stopping' ? 'Stopping…' : 'Stop'}
                  </button>
                )}
              </div>
              {scanning || status.scan?.state === 'stopping' ? (
                <p className="mt-1 px-2 text-[11px] text-text-tertiary">
                  {status.scan.total
                    ? `${(status.scan.done ?? 0).toLocaleString()} of ${status.scan.total.toLocaleString()} files`
                    : status.scan.state === 'queued'
                      ? 'Waiting to start…'
                      : `Listing files… ${(status.scan.listed ?? 0).toLocaleString()} found`}
                </p>
              ) : null}
              {status.scan.state === 'failed' && <p className="mt-1 px-2 text-[11px] text-status-error">{status.scan.error}</p>}
              {status.mounted && (
                <DescribeBox status={status} onDescribe={(body) => void describeSounds(body)} onStop={async () => {
                  try {
                    await api.post('/sfx/describe/stop')
                  } finally {
                    void mutateStatus()
                  }
                }} />
              )}
              {status.scan.state === 'stopped' && (
                <p className="mt-1 px-2 text-[11px] text-text-tertiary">
                  {status.scan.total
                    ? `Stopped at ${(status.scan.done ?? 0).toLocaleString()} of ${status.scan.total.toLocaleString()} files. Rescan carries on from there.`
                    : 'Stopped. Rescan to read the library.'}
                </p>
              )}
            </div>
          )}
        </aside>

        {/* Results */}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5 sm:px-4">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary" />
              <input
                autoFocus
                aria-label="Search sounds"
                value={q}
                onChange={(e) => onType(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
                  if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
                }}
                placeholder="Search sounds: door creak wood, rain on car roof…"
                className="h-9 w-full rounded-md border border-border bg-bg-tertiary pl-8 pr-8 text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none"
              />
              {q && (
                <button type="button" aria-label="Clear" onClick={() => onType('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary">
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <select
              aria-label="Sort"
              value={sort}
              onChange={(e) => setSort(e.target.value as typeof sort)}
              className="h-9 rounded-md border border-border bg-bg-tertiary px-2 text-sm text-text-primary"
            >
              <option value="best">Best match</option>
              <option value="name">Name</option>
              <option value="length">Shortest</option>
              <option value="newest">Newest</option>
            </select>
            <span className="text-xs text-text-tertiary">{total.toLocaleString()} sounds</span>
            {!compact && <DockButton name="sfx" />}
            {/* Docked, or on a phone where the side list is hidden. */}
            {(
              <div className={cn('flex w-full items-center gap-1.5', !compact && 'md:hidden')}>
                <select
                  aria-label="Library"
                  value={favorites ? '__fav__' : library ?? ''}
                  onChange={(e) => {
                    const v = e.target.value
                    setFavorites(v === '__fav__')
                    setLibrary(v === '' || v === '__fav__' ? null : v)
                  }}
                  className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary"
                >
                  <option value="">All libraries</option>
                  <option value={'__fav__'}>★ Favourites</option>
                  {status?.libraries.map((l) => (
                    <option key={l.key} value={l.key}>{l.name}</option>
                  ))}
                </select>
                <select
                  aria-label="Category"
                  value={category ?? ''}
                  onChange={(e) => setCategory(e.target.value || null)}
                  className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary"
                >
                  <option value="">All categories</option>
                  {status?.categories.map((c) => (
                    <option key={c.name} value={c.name}>{c.name}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {(library || category || favorites || collection || q || like) && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-4 py-1.5 text-xs text-text-secondary">
              {[
                {name:library && (status?.libraries.find(l=>l.key===library)?.name || library),clear:()=>setLibrary(null)},
                {name:category,clear:()=>setCategory(null)},
                {name:favorites?'Favourites':null,clear:()=>setFavorites(false)},
                {name:collection && (collections?.find(c=>c.id===collection)?.name || 'Collection'),clear:()=>setCollection(null)},
              ].map(({name,clear},i)=>name&&<button type="button" key={i} onClick={clear} aria-label={'Remove '+name+' filter'}
                className="inline-flex items-center gap-1 rounded-full bg-bg-tertiary px-2 py-1">{name}<X size={12}/></button>)}
              <button type="button" className="ml-auto text-accent" onClick={()=>{showAll();setCategory(null);onType('');setQuery('')}}>Clear search and filters</button>
            </div>
          )}
          {like && (
            <div className="flex items-center gap-2 border-b border-border bg-accent-muted px-4 py-1.5 text-xs text-text-secondary">
              <Sparkles className="h-3.5 w-3.5 text-accent" />
              More like <span className="truncate font-medium text-text-primary">{like.description || like.name}</span>
              <span className="flex-1" />
              <button type="button" onClick={() => setLike(null)} className="rounded px-1.5 py-0.5 hover:bg-bg-hover">Back to search</button>
            </div>
          )}
          {picked.length > 1 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-bg-secondary px-4 py-1.5 text-xs text-text-secondary">
              <span className="font-medium text-text-primary">{picked.length} picked{pickedItems.every(it=>it.duration!=null) && ' · '+length(pickedItems.reduce((sum,it)=>sum+(it.duration??0),0))}</span>
              <span className="text-text-tertiary">drag them out together, or</span>
              <CollectionMenu collections={collections ?? []} onAdd={(id) => void addTo(id, picked)} onNew={() => void newCollection(picked)} />
              <button
                type="button"
                onClick={() => void downloadAuthed(`/sfx/zip?ids=${picked.join(',')}`, 'Sounds.zip')}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-bg-hover"
              >
                <Download className="h-3.5 w-3.5" /> Download as zip
              </button>
              <button
                type="button"
                title="Claude writes a description, keywords and a category for each picked sound, from its name and folders"
                onClick={() => void describeSounds({ ids: picked })}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-bg-hover"
              >
                <Sparkles className="h-3.5 w-3.5 text-accent" /> Describe with Claude
              </button>
              <span className="flex-1" />
              <button type="button" onClick={() => setPicked([])} className="rounded px-1.5 py-0.5 hover:bg-bg-hover">Clear</button>
            </div>
          )}
          {status && !status.mounted && status.count === 0 && <NotSetUp />}
          {status && (scanning || status.scan.state === 'failed' || (status.mounted && status.count === 0) || !!status.scan.unreadable) && (
            <ScanState status={status} scanning={!!scanning} />
          )}

          <div
            ref={listRef}
            className="min-h-0 flex-1 overflow-y-auto"
            tabIndex={-1}
            // A short list can't scroll: a scroll down at the end still loads more.
            onWheel={(e) => {
              const el = e.currentTarget
              if (e.deltaY > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 4) loadMore()
            }}
          >
            {!isLoading && pages && total===0 && !!status?.count && <p role="status" className="p-4 text-sm text-text-secondary">No sounds match. Try fewer words or remove a filter.</p>}
            {items.map((it) => (
              <SoundMenu
                key={it.id}
                targets={actOn(it)}
                collections={collections ?? []}
                onPlay={() => {
                  setCurrent(it)
                  setPlayFor((p) => ({ id: it.id, n: (p?.n ?? 0) + 1 }))
                }}
                onFavorite={(ids, on) => void favoriteIds(ids, on)}
                onAdd={(id, ids) => void addTo(id, ids)}
                onNew={(ids) => void newCollection(ids)}
                onDescribe={(ids) => void describeSounds({ ids })}
                onLike={() => { setCollection(null); setFavorites(false); setLike(it) }}
                onRemove={collection ? (ids) => ids.forEach((id) => void removeFrom(id)) : undefined}
              >
              <Row
                compact={compact}
                item={it}
                active={current?.id === it.id}
                picked={picked.includes(it.id)}
                group={picked.length > 1 && picked.includes(it.id) ? pickedItems : null}
                onPick={(e) => pickRow(it, e)}
                onPlay={() => {
                  setCurrent(it)
                  setPlayFor((p) => ({ id: it.id, n: (p?.n ?? 0) + 1 }))
                }}
                onFavorite={() => void toggleFavorite(it)}
                onRemove={collection ? () => void removeFrom(it.id) : undefined}
              />
              </SoundMenu>
            ))}
            {isLoading && <p className="px-4 py-4 text-sm text-text-tertiary">Searching…</p>}
            {hasMore && !isLoading && (
              <button ref={moreRef} type="button" onClick={loadMore} disabled={fetching} className="w-full py-3 text-sm text-accent hover:bg-bg-hover disabled:text-text-tertiary">
                {fetching ? 'Loading more…' : 'Show more'}
              </button>
            )}
          </div>
        </main>
      </div>

      {current && (
        <Player
          key={current.id}
          item={current}
          playFor={playFor}
          compact={compact}
          scope={compact ? rootRef : null}
          onNext={() => move(1)}
          onPrev={() => move(-1)}
          onFavorite={() => void toggleFavorite(current)}
          extra={
            <>
              <button
                type="button"
                onClick={() => { setCollection(null); setFavorites(false); setLike(current) }}
                title="Sounds with the same words: name, category, description, keywords"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-text-secondary hover:bg-bg-hover"
              >
                <Sparkles className="h-3.5 w-3.5" /> More like this
              </button>
              <CollectionMenu collections={collections ?? []} onAdd={(id) => void addTo(id, [current.id])} onNew={() => void newCollection([current.id])} />
            </>
          }
        />
      )}
    </div>
  )
}

function Facet({ on, onClick, count, drop, onDropIds, children }: {
  on: boolean
  onClick: () => void
  count?: number
  /** Sounds dropped here go in ("fav", or a collection's id). */
  drop?: string
  onDropIds?: (target: string, ids: string[]) => void
  children: React.ReactNode
}) {
  const [over, setOver] = React.useState(false)
  const ours = (e: React.DragEvent) => !!drop && e.dataTransfer.types.includes(SFX_IDS)
  return (
    <button
      type="button"
      onClick={onClick}
      data-sfx-drop={drop}
      onDragOver={(e) => {
        if (!ours(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false)
        if (!ours(e)) return
        e.preventDefault()
        try {
          onDropIds?.(drop!, JSON.parse(e.dataTransfer.getData(SFX_IDS)) as string[])
        } catch {
          /* not ours after all */
        }
      }}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]',
        on ? 'bg-bg-hover text-text-primary' : 'text-text-secondary hover:bg-bg-hover/60',
        over && 'bg-accent-muted text-text-primary ring-1 ring-accent',
      )}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {count !== undefined && <span className="text-[11px] text-text-tertiary">{count.toLocaleString()}</span>}
    </button>
  )
}

/** The sounds in a drag, for the sidebar's favourites and collections. */
const SFX_IDS = 'application/x-ff-sfx'

/** Dragging a sound out of Chrome: Chrome writes the file where it's dropped
 *  (the desktop, a Finder window, an app that takes files). */
function dragOut(e: React.DragEvent, item: SfxItem, region?: { start: number; end: number } | null) {
  // In the FreeFrame Mac app the app does the drag, with a real file.
  if (nativeDrag(e, item, region)) return
  const url = fileHref(item, region)
  const type = region ? 'audio/wav' : item.ext === 'mp3' ? 'audio/mpeg' : item.ext.startsWith('aif') ? 'audio/aiff' : 'audio/wav'
  e.dataTransfer.effectAllowed = 'copy'
  e.dataTransfer.setData('DownloadURL', `${type}:${fileName(item, region)}:${url}`)
  e.dataTransfer.setData('text/uri-list', url)
  e.dataTransfer.setData('text/plain', fileName(item, region))
  e.dataTransfer.setData(SFX_IDS, JSON.stringify([item.id]))
}

function Row({ item, active, picked, group, onPick, onPlay, onFavorite, onRemove, compact }: {
  item: SfxItem
  active: boolean
  picked: boolean
  /** Several picked, this among them: a drag takes them all. */
  group: SfxItem[] | null
  onPick: (e: React.MouseEvent) => void
  /** Double-click (fork): play it, autoplay or not. */
  onPlay: () => void
  onFavorite: () => void
  /** In a collection: take it out. */
  onRemove?: () => void
  compact: boolean
}) {
  return (
    <div
      data-sfx-row={item.id}
      role="button"
      tabIndex={0}
      draggable
      onDragStart={(e) => (group ? dragGroup(e, group) : dragOut(e, item))}
      onPointerDown={(e) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && (group ? armDragMany(group, pressed(e)) : armDrag(item, undefined, pressed(e)))}
      onClick={onPick}
      onDoubleClick={onPlay}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onPick(e as unknown as React.MouseEvent)
      }}
      className={cn(
        // No focus box: the highlight already shows which sound is picked.
        'group flex cursor-default select-none items-center gap-3 border-b border-border/60 px-3 py-2 outline-none focus:outline-none focus-visible:outline-none sm:px-4',
        active ? 'bg-white/[0.06]' : 'hover:bg-white/[0.03]',
        // A solid colour: an opacity on the accent (a CSS variable) does nothing.
        picked && 'bg-accent-muted hover:bg-accent-muted',
      )}
    >
      <GripVertical className="h-4 w-4 shrink-0 text-text-tertiary opacity-0 group-hover:opacity-100" aria-hidden />
      <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full', active ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary text-text-secondary')}>
        <Play className="h-3.5 w-3.5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1 text-sm text-text-primary">
          <span className="truncate">{item.description || item.name}</span>
          {item.tagged_by === 'claude' && (
            <span title="Described by Claude" className="shrink-0">
              <Sparkles className="h-3 w-3 text-accent" aria-label="Described by Claude" />
            </span>
          )}
        </span>
        <span className="block truncate text-[11px] text-text-tertiary">
          {item.name}
          {item.library ? ` · ${item.library}` : ''}
          {item.category ? ` · ${item.category}${item.subcategory ? ` ${item.subcategory}` : ''}` : ''}
        </span>
      </span>
      {!compact && <span className="hidden w-32 shrink-0 text-right text-[11px] text-text-tertiary sm:block">{format(item)}</span>}
      <span className="w-12 shrink-0 text-right font-mono text-xs text-text-secondary">{length(item.duration)}</span>
      <button
        type="button"
        aria-label={item.favorite ? 'Remove from favourites' : 'Add to favourites'}
        onClick={(e) => {
          e.stopPropagation()
          onFavorite()
        }}
        className={cn('shrink-0 rounded p-1', item.favorite ? 'text-amber-300' : 'text-text-tertiary opacity-0 hover:text-text-primary group-hover:opacity-100')}
      >
        <Star className="h-4 w-4" fill={item.favorite ? 'currentColor' : 'none'} />
      </button>
      {onRemove && (
        <button
          type="button"
          aria-label="Take out of this collection"
          title="Take out of this collection"
          onClick={(e) => {
            e.stopPropagation()
            onRemove()
          }}
          className="shrink-0 rounded p-1 text-text-tertiary opacity-0 hover:text-text-primary group-hover:opacity-100"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

/** Several sounds dragged out of a browser: one zip of them (a browser
 *  hands over one file per drag). The Mac app drags them as separate files. */
function dragGroup(e: React.DragEvent, items: SfxItem[]) {
  if (nativeDrag(e)) return
  const url = apiHref(`/sfx/zip?ids=${items.map((x) => x.id).join(',')}`)
  e.dataTransfer.effectAllowed = 'copy'
  e.dataTransfer.setData('DownloadURL', `application/zip:Sounds.zip:${url}`)
  e.dataTransfer.setData(SFX_IDS, JSON.stringify(items.map((x) => x.id)))
}

/** A sound's right-click menu (fork): for the picked sounds when it's among them. */
function SoundMenu({ targets, collections, onPlay, onFavorite, onAdd, onNew, onDescribe, onLike, onRemove, children }: {
  targets: SfxItem[]
  collections: SfxCollection[]
  onPlay: () => void
  onFavorite: (ids: string[], on: boolean) => void
  onAdd: (collectionId: string, ids: string[]) => void
  onNew: (ids: string[]) => void
  onDescribe: (ids: string[]) => void
  onLike: () => void
  onRemove?: (ids: string[]) => void
  children: React.ReactNode
}) {
  const ids = targets.map((t) => t.id)
  const one = targets.length === 1
  const allFav = targets.every((t) => t.favorite)
  const item = 'flex cursor-default items-center gap-2 rounded px-2.5 py-1.5 text-[13px] text-text-secondary outline-none data-[highlighted]:bg-bg-hover data-[highlighted]:text-text-primary'
  const copyPath = () => {
    const root = macRoot()
    const text = targets.map((t) => (root ? `${root}/${t.rel_path}` : t.rel_path)).join('\n')
    void navigator.clipboard?.writeText(text)
  }
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div>{children}</div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="z-50 min-w-[13rem] rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
          {!one && <ContextMenu.Label className="px-2.5 py-1 text-[11px] text-text-tertiary">{targets.length} sounds</ContextMenu.Label>}
          {one && (
            <ContextMenu.Item className={item} onSelect={onPlay}>
              <Play className="h-3.5 w-3.5" /> Play
            </ContextMenu.Item>
          )}
          <ContextMenu.Item className={item} onSelect={() => onFavorite(ids, !allFav)}>
            <Star className="h-3.5 w-3.5" /> {allFav ? 'Remove from favourites' : 'Add to favourites'}
          </ContextMenu.Item>
          <ContextMenu.Sub>
            <ContextMenu.SubTrigger className={item}>
              <ListMusic className="h-3.5 w-3.5" /> Add to collection
            </ContextMenu.SubTrigger>
            <ContextMenu.Portal>
              <ContextMenu.SubContent className="z-50 max-h-72 min-w-[12rem] overflow-y-auto rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
                {collections.map((c) => (
                  <ContextMenu.Item key={c.id} className={item} onSelect={() => onAdd(c.id, ids)}>
                    {c.name}
                  </ContextMenu.Item>
                ))}
                {collections.length > 0 && <ContextMenu.Separator className="my-1 h-px bg-border" />}
                <ContextMenu.Item className={item} onSelect={() => onNew(ids)}>
                  <Plus className="h-3.5 w-3.5" /> New collection…
                </ContextMenu.Item>
              </ContextMenu.SubContent>
            </ContextMenu.Portal>
          </ContextMenu.Sub>
          {onRemove && (
            <ContextMenu.Item className={item} onSelect={() => onRemove(ids)}>
              <X className="h-3.5 w-3.5" /> Remove from this collection
            </ContextMenu.Item>
          )}
          <ContextMenu.Separator className="my-1 h-px bg-border" />
          <ContextMenu.Item className={item} onSelect={() => onDescribe(ids)}>
            <Sparkles className="h-3.5 w-3.5" /> {targets.some((t) => t.tagged_by === 'claude') ? 'Describe again with Claude' : 'Describe with Claude'}
          </ContextMenu.Item>
          {one && (
            <ContextMenu.Item className={item} onSelect={onLike}>
              <Search className="h-3.5 w-3.5" /> More like this
            </ContextMenu.Item>
          )}
          <ContextMenu.Separator className="my-1 h-px bg-border" />
          <ContextMenu.Item className={item} onSelect={copyPath}>
            <Copy className="h-3.5 w-3.5" /> {one ? 'Copy file path' : 'Copy file paths'}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

/** Add to a collection, or start a new one with it. */
function CollectionMenu({ collections, onAdd, onNew }: { collections: SfxCollection[]; onAdd: (id: string) => void; onNew: () => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-text-secondary hover:bg-bg-hover">
          <ListMusic className="h-3.5 w-3.5" /> Add to collection
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content sideOffset={4} align="end" className="z-50 max-h-72 min-w-[200px] overflow-y-auto rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
          {collections.map((c) => (
            <DropdownMenu.Item key={c.id} onSelect={() => onAdd(c.id)} className="cursor-pointer rounded px-2.5 py-1.5 text-sm text-text-primary outline-none data-[highlighted]:bg-bg-hover">
              {c.name}
            </DropdownMenu.Item>
          ))}
          {collections.length > 0 && <DropdownMenu.Separator className="my-1 h-px bg-border" />}
          <DropdownMenu.Item onSelect={onNew} className="flex cursor-pointer items-center gap-1.5 rounded px-2.5 py-1.5 text-sm text-accent outline-none data-[highlighted]:bg-bg-hover">
            <Plus className="h-3.5 w-3.5" /> New collection…
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function NotSetUp() {
  return (
    <div className="m-4 max-w-2xl rounded-lg border border-border bg-bg-secondary/40 p-4 text-sm text-text-secondary">
      <p className="font-medium text-text-primary">Point FreeFrame at your sound library</p>
      <p className="mt-1">
        In <code>.env.prod</code> on the NAS, add the library folder&apos;s path, then update the server:
      </p>
      <pre className="mt-2 rounded bg-bg-tertiary px-3 py-2 text-xs">SFX_LIBRARY_HOST=/volume1/SFX</pre>
      <p className="mt-2 text-xs text-text-tertiary">
        Use your library&apos;s shared folder (e.g. <code>/volume1/SFX</code>). Each folder directly inside it shows as a library.
        FreeFrame only reads it: nothing is copied, moved or changed. Already added? Run the update once more.
      </p>
    </div>
  )
}

/** The sound at the bottom: waveform, play, a selection, pitch, drag out. */
function Player({ item, playFor, onNext, onPrev, onFavorite, compact, scope, extra }: {
  item: SfxItem
  /** A double-click asked for this sound to play (fork), autoplay or not. */
  playFor?: { id: string; n: number } | null
  /** More buttons beside Favourite (More like this, Add to collection). */
  extra?: React.ReactNode
  onNext: () => void
  onPrev: () => void
  onFavorite: () => void
  compact: boolean
  /** Only take keys while focus is inside this (a floating window). */
  scope: React.RefObject<HTMLDivElement | null> | null
}) {
  const audioRef = React.useRef<HTMLAudioElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const { data: wave } = useSWR<{ peaks: number[]; duration: number | null }>(`/sfx/files/${item.id}/peaks`, (k: string) =>
    api.get<{ peaks: number[]; duration: number | null }>(k),
  )
  const [playing, setPlaying] = React.useState(false)
  const [at, setAt] = React.useState(0)
  const [dur, setDur] = React.useState(item.duration ?? 0)
  const [region, setRegion] = React.useState<{ start: number; end: number } | null>(null)
  const [loop, setLoop] = React.useState(false)
  const [semis, setSemis] = React.useState(0)
  // In the Mac app: have the file ready before it's dragged.
  React.useEffect(() => {
    const t = setTimeout(() => prepareDrag(item, region), 300)
    return () => clearTimeout(t)
  }, [item, region])
  // Preview volume, kept per browser; files you drag or download are untouched.
  const [volume, setVolume] = React.useState(1)
  React.useEffect(() => {
    const t = setTimeout(() => {
      try {
        const v = Number(window.localStorage.getItem('ff-sfx-volume'))
        if (window.localStorage.getItem('ff-sfx-volume') !== null && v >= 0 && v <= 1) setVolume(v)
      } catch {
        // not kept
      }
    }, 0)
    return () => clearTimeout(t)
  }, [])
  React.useEffect(() => {
    const a = audioRef.current
    if (a) a.volume = volume
  }, [volume])
  const [note, setNote] = React.useState<string | null>(null)
  const drag = React.useRef<{ from: number } | null>(null)
  const regionRef = React.useRef(region)
  const loopRef = React.useRef(loop)
  React.useEffect(() => {
    regionRef.current = region
    loopRef.current = loop
  }, [region, loop])

  // Play as soon as a sound is picked, like Soundly.
  const audioUrl = item.audio
  const ext = item.ext
  const size = item.size
  // Where a streamed sound started (seconds): its clock is this plus the
  // player's. Zero for everything else.
  const offsetRef = React.useRef(0)
  const streamRef = React.useRef(false)
  const now = (a: HTMLAudioElement) => clock(offsetRef, a)
  const seek = (a: HTMLAudioElement, t: number) => seekTo(offsetRef, streamRef, audioUrl, a, t)
  // Play a sound as soon as it's picked; drag on the waveform to select
  // (off: dragging just moves the playhead). Both remembered per browser.
  const [autoplay, setAutoplay] = useRemembered('ff-sfx-autoplay', true)
  const [selecting, setSelecting] = useRemembered('ff-sfx-select', false)
  const autoRef = React.useRef(autoplay)
  React.useEffect(() => {
    autoRef.current = autoplay
  }, [autoplay])
  React.useEffect(() => {
    const a = audioRef.current
    if (!a) return
    offsetRef.current = 0
    streamRef.current = streamed(ext, size, a)
    a.src = apiHref(streamRef.current ? `${audioUrl}&t=0` : playUrl(audioUrl, ext, a))
    if (autoRef.current) void a.play().catch(() => {})
    let raf = 0
    const tick = () => {
      const r = regionRef.current
      if (r && !a.paused && clock(offsetRef, a) >= r.end) {
        if (loopRef.current) {
          seekTo(offsetRef, streamRef, audioUrl, a, r.start)
          void a.play().catch(() => {})
        } else a.pause()
      }
      setAt(clock(offsetRef, a))
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      a.pause()
    }
  }, [audioUrl, ext, size])

  // Double-clicked (fork): play from the top, even with autoplay off.
  const playWanted = playFor && playFor.id === item.id ? playFor.n : 0
  React.useEffect(() => {
    const a = audioRef.current
    if (!a || !playWanted) return
    void a.play().catch(() => {})
  }, [playWanted])

  React.useEffect(() => {
    const a = audioRef.current
    if (!a) return
    a.loop = loop && !region && !streamRef.current
  }, [loop, region])

  React.useEffect(() => {
    const a = audioRef.current
    if (!a) return
    // Pitch as on a tape machine: faster is higher.
    const pa = a as HTMLAudioElement & { preservesPitch?: boolean; webkitPreservesPitch?: boolean }
    pa.preservesPitch = false
    pa.webkitPreservesPitch = false
    a.playbackRate = Math.pow(2, semis / 12)
  }, [semis])

  // Draw the waveform, the selection and the playhead.
  React.useEffect(() => {
    const c = canvasRef.current
    if (!c) return
    const w = c.clientWidth
    const h = c.clientHeight
    const dpr = window.devicePixelRatio || 1
    if (c.width !== w * dpr) c.width = w * dpr
    if (c.height !== h * dpr) c.height = h * dpr
    const g = c.getContext('2d')
    if (!g) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w, h)
    const peaks = wave?.peaks ?? []
    const d = dur || 1
    if (region) {
      g.fillStyle = 'rgba(99,102,241,0.22)'
      g.fillRect((region.start / d) * w, 0, ((region.end - region.start) / d) * w, h)
    }
    const played = (at / d) * w
    for (let x = 0; x < w; x++) {
      const p = peaks.length ? peaks[Math.floor((x / w) * peaks.length)] ?? 0 : 0.02
      const bar = Math.max(1, p * (h - 6))
      g.fillStyle = x < played ? 'rgba(129,140,248,0.95)' : 'rgba(255,255,255,0.45)'
      g.fillRect(x, (h - bar) / 2, 1, bar)
    }
    g.fillStyle = '#fff'
    g.fillRect(Math.min(w - 1, played), 0, 1, h)
  }, [wave, at, dur, region])

  const changeVolume = (v: number) => {
    setVolume(v)
    try {
      window.localStorage.setItem('ff-sfx-volume', String(v))
    } catch {
      // not kept
    }
  }

  const toggle = () => {
    const a = audioRef.current
    if (!a) return
    if (a.paused) {
      if (region && (now(a) < region.start || now(a) >= region.end)) seek(a, region.start)
      void a.play()
    } else a.pause()
  }

  // Space plays and stops; ↑/↓ move through the list; Escape clears the selection.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (scope && !scope.current?.contains(document.activeElement)) return
      const t = e.target as HTMLElement | null
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
      if (e.key === ' ' && !typing) {
        e.preventDefault()
        toggle()
      } else if (e.key === 'ArrowDown' && !typing) {
        e.preventDefault()
        onNext()
      } else if (e.key === 'ArrowUp' && !typing) {
        e.preventDefault()
        onPrev()
      } else if (e.key === 'Escape') setRegion(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const timeAt = (clientX: number) => {
    const c = canvasRef.current
    if (!c) return 0
    const r = c.getBoundingClientRect()
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * (dur || 0)
  }

  const copyPath = async () => {
    let root = macRoot()
    if (!root) {
      const v = window.prompt('Where is the sound library mounted on this Mac? (e.g. /Volumes/Sound Effects)', '/Volumes/')
      if (!v) return
      root = v.replace(/\/$/, '')
      setMacRoot(root)
    }
    await navigator.clipboard.writeText(`${root}/${item.rel_path}`)
    setNote('Path copied')
    setTimeout(() => setNote(null), 1500)
  }

  return (
    <div className="shrink-0 border-t border-border bg-bg-secondary px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-4">
      <audio
        ref={audioRef}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        // AIFF and the like are converted as they play, so the browser can't
        // tell how long they are (Infinity): the index knows.
        onLoadedMetadata={(e) => setDur(Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0 ? e.currentTarget.duration : item.duration ?? 0)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} className="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-text-inverse">
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-text-primary">{item.description || item.name}</p>
          <p className="truncate text-[11px] text-text-tertiary">
            {item.rel_path} · {format(item)}
          </p>
        </div>
        <span className="font-mono text-xs text-text-secondary">
          {length(at)} / {length(dur)}
          {region && <span className="ml-2 text-accent">sel {length(region.end - region.start)}</span>}
        </span>
      </div>

      <canvas
        ref={canvasRef}
        className={cn('mt-2 w-full touch-none', selecting ? 'cursor-text' : 'cursor-pointer', 'rounded bg-black/30', compact ? 'h-14' : 'h-20')}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { from: timeAt(e.clientX) }
        }}
        onPointerMove={(e) => {
          if (!drag.current) return
          const t = timeAt(e.clientX)
          if (!selecting) {
            // Scrub: the playhead follows the pointer.
            const el = audioRef.current
            if (el && !streamRef.current) seek(el, t)
            else setAt(t)
            return
          }
          const a = Math.min(drag.current.from, t)
          const b = Math.max(drag.current.from, t)
          if (b - a > 0.02) setRegion({ start: a, end: b })
        }}
        onPointerUp={(e) => {
          const from = drag.current?.from ?? 0
          drag.current = null
          const t = timeAt(e.clientX)
          const a = audioRef.current
          if (!a) return
          if (!selecting || Math.abs(t - from) <= 0.02) {
            // A click: play from there (and forget the selection if outside it).
            if (region && (t < region.start || t > region.end)) setRegion(null)
            seek(a, t)
          } else {
            seek(a, Math.min(from, t))
          }
          void a.play()
        }}
      />

      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <div
          draggable
          onDragStart={(e) => dragOut(e, item, region)}
          onPointerDown={(e) => e.button === 0 && armDrag(item, region, pressed(e))}
          title="Drag onto the desktop, a Finder window or an Avid bin"
          className="inline-flex cursor-grab select-none items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1.5 font-medium text-accent active:cursor-grabbing"
        >
          <GripVertical className="h-3.5 w-3.5" /> Drag {region ? 'selection' : 'sound'}
        </div>
        <SessionList label="Spot sound" items={[{source:'SFX',title:item.name,detail:region?region.start.toFixed(3)+'–'+region.end.toFixed(3)+' s':'Whole file'}]}/>
        <a href={fileHref(item, region)} download={fileName(item, region)} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-text-secondary hover:bg-bg-hover">
          <Download className="h-3.5 w-3.5" /> Download
        </a>
        <button type="button" onClick={() => void copyPath()} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-text-secondary hover:bg-bg-hover" title="The file's path on your Mac, where the NAS share is mounted">
          <FolderOpen className="h-3.5 w-3.5" /> {note ?? 'Copy Mac path'}
        </button>
        <button type="button" onClick={() => setLoop((v) => !v)} className={cn('inline-flex items-center gap-1 rounded-md px-2 py-1.5', loop ? 'bg-accent/15 text-accent' : 'text-text-secondary hover:bg-bg-hover')}>
          <Repeat className="h-3.5 w-3.5" /> Loop
        </button>
        <button
          type="button"
          onClick={() => setAutoplay(!autoplay)}
          aria-pressed={autoplay}
          title="Play each sound as soon as you pick it"
          className={cn('inline-flex items-center gap-1 rounded-md px-2 py-1.5', autoplay ? 'bg-accent/15 text-accent' : 'text-text-secondary hover:bg-bg-hover')}
        >
          <Play className="h-3.5 w-3.5" /> Auto-play
        </button>
        <button
          type="button"
          onClick={() => setSelecting(!selecting)}
          aria-pressed={selecting}
          title={selecting ? 'Dragging on the waveform selects a part (to loop or drag out). Click to just move the playhead instead.' : 'Turn on to select a part of the sound by dragging on the waveform'}
          className={cn('inline-flex items-center gap-1 rounded-md px-2 py-1.5', selecting ? 'bg-accent/15 text-accent' : 'text-text-secondary hover:bg-bg-hover')}
        >
          <Scissors className="h-3.5 w-3.5" /> Select
        </button>
        <label className="inline-flex items-center gap-1.5 px-2 text-text-secondary" title="Preview volume. The file you drag or download is unchanged.">
          <button
            type="button"
            aria-label={volume ? 'Mute' : 'Unmute'}
            onClick={(e) => {
              e.preventDefault()
              changeVolume(volume ? 0 : 1)
            }}
            className="rounded p-0.5 hover:bg-bg-hover hover:text-text-primary"
          >
            {volume ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
          </button>
          <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => changeVolume(Number(e.target.value))} aria-label="Preview volume" className="w-24 accent-[var(--accent,#6366f1)]" />
          <span className="w-9 font-mono">{Math.round(volume * 100)}%</span>
        </label>
        <label className="inline-flex items-center gap-1.5 px-2 text-text-secondary" title="Pitch while previewing (faster is higher). The file you drag is unchanged.">
          Pitch
          <input type="range" min={-12} max={12} step={1} value={semis} onChange={(e) => setSemis(Number(e.target.value))} className="w-24 accent-[var(--accent,#6366f1)]" />
          <span className="w-8 font-mono">{semis > 0 ? `+${semis}` : semis}</span>
        </label>
        {region && (
          <button type="button" onClick={() => setRegion(null)} className="rounded-md px-2 py-1.5 text-text-tertiary hover:bg-bg-hover">
            Clear selection
          </button>
        )}
        <div className="flex-1" />
        {extra}
        <button type="button" onClick={onFavorite} className={cn('inline-flex items-center gap-1 rounded-md px-2 py-1.5', item.favorite ? 'text-amber-300' : 'text-text-secondary hover:bg-bg-hover')}>
          <Star className="h-3.5 w-3.5" fill={item.favorite ? 'currentColor' : 'none'} /> {item.favorite ? 'Favourite' : 'Add to favourites'}
        </button>
      </div>
    </div>
  )
}

/** How reading the library is going: a bar while it runs, and what came of
 *  it when nothing was found or some folders couldn't be opened. */
function ScanState({ status, scanning }: { status: SfxStatus; scanning: boolean }) {
  const sc = status.scan
  const total = sc.total ?? 0
  const done = sc.done ?? 0
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : null
  return (
    <div className="mx-3 my-3 rounded-lg border border-border bg-bg-secondary/40 p-3 text-sm sm:mx-4">
      {scanning ? (
        <>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-medium text-text-primary">{sc.state === 'queued' ? 'Starting…' : 'Reading the library'}</span>
            <span className="font-mono text-xs text-text-secondary">{pct !== null ? `${pct}%` : ''}</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
            {pct !== null ? (
              <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${pct}%` }} />
            ) : (
              <div className="h-full w-1/3 animate-pulse rounded-full bg-accent/70" />
            )}
          </div>
          <p className="mt-1.5 text-xs text-text-tertiary">
            {total ? `${done.toLocaleString()} of ${total.toLocaleString()} files` : 'Finding the files…'}
            {sc.added ? ` · ${sc.added.toLocaleString()} new` : ''}
            {sc.changed ? ` · ${sc.changed.toLocaleString()} changed` : ''}. You can keep working: sounds appear as they&rsquo;re read.
          </p>
        </>
      ) : sc.state === 'failed' ? (
        <p className="text-status-error">{sc.error || 'Reading the library stopped.'}</p>
      ) : status.count === 0 ? (
        <p className="text-text-secondary">
          {sc.state === 'done'
            ? `Read the folder: ${total.toLocaleString()} sound file${total === 1 ? '' : 's'} found.${total === 0 ? ' Check the folder has .wav, .aif, .mp3 or .flac files in it, and that FreeFrame may read it.' : ''}`
            : `The library hasn't been read yet. ${status.can_scan ? 'Use Rescan library.' : 'Ask an admin to rescan it.'}`}
        </p>
      ) : null}
      {!scanning && !!sc.unreadable && (
        <p className="mt-1 text-xs text-amber-300">
          {sc.unreadable} folder{sc.unreadable === 1 ? '' : 's'} couldn&apos;t be opened{sc.unreadable_example ? ` (e.g. ${sc.unreadable_example})` : ''}: their
          permissions don&apos;t let FreeFrame read them. In DSM, give Everyone Read only on the shared folder.
        </p>
      )}
    </div>
  )
}


/** Claude describing sounds (fork): the untagged ones, or the whole library
 * once (a maker's description is kept; Claude adds keywords and a category). */
function DescribeBox({
  status,
  onDescribe,
  onStop,
}: {
  status: SfxStatus
  onDescribe: (body: { limit?: number; everything?: boolean }) => void
  onStop: () => void
}) {
  const d = status.describe
  const busy = ['running', 'queued', 'stopping'].includes(d?.state ?? '')
  const untagged = status.untagged ?? 0
  const left = status.not_by_claude ?? 0
  if (!busy && !untagged && !left) return null
  // About $0.04 per thousand sounds on Haiku 5.5, read from the tokens it uses.
  const cost = (n: number) => {
    const usd = (n / 1000) * 0.04
    return usd < 1 ? 'under $1' : `about $${Math.ceil(usd)}`
  }
  const hours = (n: number) => {
    const h = n / 60 / 4 / 180 // 60 a request, 4 at once, ~180 requests an hour each
    return h < 1 ? 'under an hour' : `about ${Math.ceil(h)} hours`
  }
  const pct = d?.total ? Math.min(100, Math.round(((d.done ?? 0) / d.total) * 100)) : 0
  return (
    <div className="mt-2">
      {busy ? (
        <div className="px-2 py-1 text-xs text-text-secondary">
          <p className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
            <span className="min-w-0 flex-1">
              {d?.state === 'stopping'
                ? 'Stopping…'
                : d?.state === 'queued'
                  ? 'Waiting to start…'
                  : `Describing… ${(d?.done ?? 0).toLocaleString()} of ${(d?.total ?? 0).toLocaleString()}`}
            </span>
            {d?.state !== 'stopping' && (
              <button type="button" onClick={onStop} className="rounded px-1.5 py-0.5 hover:bg-bg-hover hover:text-text-primary">
                Stop
              </button>
            )}
          </p>
          {d?.everything && d?.state === 'running' && (
            <span className="mt-1 block h-1 overflow-hidden rounded-full bg-bg-tertiary">
              <span className="block h-full bg-accent" style={{ width: `${pct}%` }} />
            </span>
          )}
        </div>
      ) : (
        <>
          {untagged > 0 && (
            <>
              <p className="flex items-center gap-1.5 px-2 pt-1 text-xs text-text-secondary">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
                {untagged.toLocaleString()} sounds have no description
              </p>
              <div
                className="flex flex-wrap gap-1 px-1 pt-1"
                title="Claude writes a description, keywords and a category for each, from its file name and folders (only the names are sent, not the audio). Or pick sounds in the list (⌘/Shift-click) and describe just those."
              >
                <button type="button" onClick={() => onDescribe({ limit: 50 })} className="rounded-md px-1.5 py-1 text-xs text-accent hover:bg-bg-hover">
                  Try 50
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(`Describe all ${untagged.toLocaleString()} with Claude? It costs ${cost(untagged)}.`)) onDescribe({})
                  }}
                  className="rounded-md px-1.5 py-1 text-xs text-text-secondary hover:bg-bg-hover"
                >
                  Describe all
                </button>
              </div>
            </>
          )}
          {left > untagged && (
            <button
              type="button"
              title="Every sound Claude hasn't been through. A description from the library's maker is kept and Claude adds keywords and a category from it; sounds without one get a description too. It can be stopped and carries on from where it got to."
              onClick={() => {
                if (
                  window.confirm(
                    `Have Claude go through ${left.toLocaleString()} sounds? Descriptions from the library makers are kept; Claude adds keywords and categories. It costs ${cost(left)} and takes ${hours(left)}. You can stop it and carry on later.`,
                  )
                )
                  onDescribe({ everything: true })
              }}
              className="mx-1 mt-1 flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs text-text-secondary hover:bg-bg-hover"
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
              Describe everything ({left.toLocaleString()} not yet by Claude)
            </button>
          )}
        </>
      )}
      {d?.state === 'failed' && <p className="px-2 text-[11px] text-status-error">{d.error}</p>}
      {d?.state === 'stopped' && d?.everything && left > 0 && (
        <p className="px-2 text-[11px] text-text-tertiary">Stopped. Describe everything carries on from here.</p>
      )}
    </div>
  )
}
