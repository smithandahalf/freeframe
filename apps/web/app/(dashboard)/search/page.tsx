'use client'

/**
 * Search (fork, after Frame.io's): one bar across every project you can see,
 * with filters for status, type, upload date, length, assignee and words said
 * in a transcript. The filters live in the address, so a search can be
 * bookmarked or sent. Backed by GET /me/assets.
 */
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Check, ChevronDown, FileText, Image as ImageIcon, Music, Search as SearchIcon, Video, X } from 'lucide-react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { usePageTitle } from '@/hooks/use-page-title'
import { Badge } from '@/components/shared/badge'
import type { AssetResponse, Project } from '@/types'

type Params = Record<string, string>

const STATUSES: [string, string][] = [
  ['draft', 'Draft'],
  ['in_review', 'In Review'],
  ['approved', 'Approved'],
  ['rejected', 'Rejected'],
  ['archived', 'Archived'],
]
const TYPES: [string, string][] = [
  ['video', 'Video'],
  ['audio', 'Audio'],
  ['image', 'Image'],
  ['image_carousel', 'Image set'],
  ['document', 'PDF'],
]
const DAY = 86_400_000
const isoDaysAgo = (d: number) => new Date(Date.now() - d * DAY).toISOString().slice(0, 10)
const startOfYear = () => `${new Date().getFullYear()}-01-01`
const UPLOADED: [string, string, Params][] = [
  ['24h', 'Last 24 hours', { after: isoDaysAgo(1) }],
  ['7d', 'Last 7 days', { after: isoDaysAgo(7) }],
  ['30d', 'Last 30 days', { after: isoDaysAgo(30) }],
  ['year', 'This year', { after: startOfYear() }],
  ['older', 'Before this year', { before: startOfYear() }],
]
const LENGTHS: [string, string, Params][] = [
  ['30s', 'Under 30 seconds', { max_duration: '30' }],
  ['2m', 'Under 2 minutes', { max_duration: '120' }],
  ['2-10', '2 to 10 minutes', { min_duration: '120', max_duration: '600' }],
  ['10m', 'Over 10 minutes', { min_duration: '600' }],
]

const SUGGESTIONS: { lead: string; value: string; tail?: string; set: Params; focus?: 'q' | 'transcript' }[] = [
  { lead: 'Show me all assets that have a status of', value: 'Approved', set: { status: 'approved' } },
  { lead: 'Find clips mentioning', value: 'budget review', tail: 'in transcription', set: { transcript: 'budget review' }, focus: 'transcript' },
  { lead: 'Pull images and videos added before', value: 'this year', set: { asset_type: 'image,video', when: 'older' } },
  { lead: 'Display videos shorter than', value: '30 seconds', set: { asset_type: 'video', length: '30s' } },
  { lead: 'Show what is', value: 'assigned to me', set: { assignee: 'me' } },
  { lead: 'List video uploads from the last', value: '7 days', set: { asset_type: 'video', when: '7d' } },
]

const typeIcon: Record<string, React.ElementType> = {
  video: Video,
  audio: Music,
  image: ImageIcon,
  image_carousel: ImageIcon,
  document: FileText,
}

function SearchPage() {
  usePageTitle('Search')
  const router = useRouter()
  const pathname = usePathname()
  const sp = useSearchParams()
  const get = (k: string) => sp.get(k) ?? ''
  const q = get('q')
  const transcript = get('transcript')
  const status = get('status')
  const types = get('asset_type')
  const when = get('when')
  const length = get('length')
  const assignee = get('assignee')

  const [draft, setDraft] = React.useState(q)
  const [draftSaid, setDraftSaid] = React.useState(transcript)
  const [showSaid, setShowSaid] = React.useState(!!transcript)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const saidRef = React.useRef<HTMLInputElement>(null)

  const update = React.useCallback(
    (patch: Params) => {
      const next = new URLSearchParams(sp.toString())
      for (const [k, v] of Object.entries(patch)) {
        if (v) next.set(k, v)
        else next.delete(k)
      }
      const s = next.toString()
      router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false })
    },
    [sp, router, pathname],
  )

  // Typing searches after a short pause.
  React.useEffect(() => {
    if (draft === q) return
    const t = window.setTimeout(() => update({ q: draft.trim() }), 250)
    return () => window.clearTimeout(t)
  }, [draft, q, update])
  React.useEffect(() => {
    if (draftSaid === transcript) return
    const t = window.setTimeout(() => update({ transcript: draftSaid.trim() }), 350)
    return () => window.clearTimeout(t)
  }, [draftSaid, transcript, update])

  // "/" or ⌘K-style focus on arrival.
  React.useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const anything = !!(q || transcript || status || types || when || length || assignee)
  const apiParams = new URLSearchParams({ limit: '100' })
  if (q) {
    apiParams.set('q', q)
    apiParams.set('in_text', 'true')
  }
  if (transcript) apiParams.set('transcript', transcript)
  if (status) apiParams.set('status', status)
  if (types) apiParams.set('asset_type', types)
  if (assignee) apiParams.set('assignee', assignee)
  for (const [k, v] of Object.entries(UPLOADED.find(([id]) => id === when)?.[2] ?? {})) apiParams.set(k, v)
  for (const [k, v] of Object.entries(LENGTHS.find(([id]) => id === length)?.[2] ?? {})) apiParams.set(k, v)
  const key = anything ? `/me/assets?${apiParams.toString()}` : null
  const { data: results, isLoading } = useSWR<AssetResponse[]>(key, (k: string) => api.get<AssetResponse[]>(k), {
    keepPreviousData: true,
  })
  const { data: projects } = useSWR<Project[]>('/projects', () => api.get<Project[]>('/projects'))
  const projectName = React.useMemo(
    () => new Map((projects ?? []).map((p) => [p.id, p.name])),
    [projects],
  )

  function applySuggestion(s: (typeof SUGGESTIONS)[number]) {
    const next: Params = { q: '', transcript: '', status: '', asset_type: '', when: '', length: '', assignee: '', ...s.set }
    setDraft('')
    if (s.set.transcript) {
      setShowSaid(true)
      setDraftSaid(s.set.transcript)
    } else {
      setDraftSaid('')
    }
    update(next)
    window.setTimeout(() => (s.focus === 'transcript' ? saidRef.current : inputRef.current)?.select(), 0)
  }

  function clearAll() {
    setDraft('')
    setDraftSaid('')
    setShowSaid(false)
    update({ q: '', transcript: '', status: '', asset_type: '', when: '', length: '', assignee: '' })
    inputRef.current?.focus()
  }

  const typeSet = new Set(types ? types.split(',') : [])

  return (
    <div className="flex min-h-full flex-col">
      {/* The bar */}
      <div className="sticky top-0 z-10 border-b border-border bg-bg-primary/95 px-4 pb-3 pt-4 backdrop-blur">
        <div className="mx-auto max-w-3xl">
          <label className="flex h-11 items-center gap-3 rounded-xl border-2 border-accent/70 bg-bg-secondary px-4 focus-within:border-accent">
            <SearchIcon className="h-5 w-5 shrink-0 text-text-tertiary" />
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setDraft('')}
              placeholder="Search names, descriptions and keywords"
              className="min-w-0 flex-1 bg-transparent text-[15px] text-text-primary outline-none placeholder:text-text-tertiary"
              aria-label="Search"
            />
            {anything && (
              <button type="button" onClick={clearAll} className="text-xs text-text-tertiary hover:text-text-primary">
                Clear
              </button>
            )}
          </label>

          {/* Filters */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <FilterMenu
              label="Status"
              value={STATUSES.find(([id]) => id === status)?.[1]}
              options={STATUSES}
              selected={(id) => id === status}
              onPick={(id) => update({ status: id === status ? '' : id })}
              onClear={() => update({ status: '' })}
            />
            <FilterMenu
              label="Type"
              value={typeSet.size ? TYPES.filter(([id]) => typeSet.has(id)).map(([, l]) => l).join(', ') : undefined}
              options={TYPES}
              selected={(id) => typeSet.has(id)}
              keepOpen
              onPick={(id) => {
                const next = new Set(typeSet)
                if (next.has(id)) next.delete(id)
                else next.add(id)
                update({ asset_type: [...next].join(',') })
              }}
              onClear={() => update({ asset_type: '' })}
            />
            <FilterMenu
              label="Uploaded"
              value={UPLOADED.find(([id]) => id === when)?.[1]}
              options={UPLOADED.map(([id, l]) => [id, l])}
              selected={(id) => id === when}
              onPick={(id) => update({ when: id === when ? '' : id })}
              onClear={() => update({ when: '' })}
            />
            <FilterMenu
              label="Length"
              value={LENGTHS.find(([id]) => id === length)?.[1]}
              options={LENGTHS.map(([id, l]) => [id, l])}
              selected={(id) => id === length}
              onPick={(id) => update({ length: id === length ? '' : id })}
              onClear={() => update({ length: '' })}
            />
            <Chip active={assignee === 'me'} onClick={() => update({ assignee: assignee === 'me' ? '' : 'me' })}>
              Assigned to me
            </Chip>
            <Chip
              active={showSaid || !!transcript}
              onClick={() => {
                if (showSaid || transcript) {
                  setShowSaid(false)
                  setDraftSaid('')
                  update({ transcript: '' })
                } else {
                  setShowSaid(true)
                  window.setTimeout(() => saidRef.current?.focus(), 0)
                }
              }}
            >
              Said in transcript
            </Chip>
          </div>

          {(showSaid || transcript) && (
            <label className="mt-2 flex h-9 items-center gap-2 rounded-lg border border-border bg-bg-secondary px-3">
              <span className="shrink-0 text-xs text-text-tertiary">Transcript includes</span>
              <input
                ref={saidRef}
                value={draftSaid}
                onChange={(e) => setDraftSaid(e.target.value)}
                placeholder="words someone says"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-text-primary outline-none placeholder:text-text-tertiary"
              />
            </label>
          )}
        </div>
      </div>

      {/* Results, or the empty state with suggestions */}
      <div className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">
        {!anything ? (
          <div className="flex flex-col items-center pt-[8vh]">
            <EmptyArt />
            <p className="mt-6 text-sm text-text-secondary">Search for status, assignee, keywords, and more</p>
            <div className="mt-10 grid w-full gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s.lead}
                  type="button"
                  onClick={() => applySuggestion(s)}
                  className="rounded-xl bg-bg-secondary px-5 py-4 text-left text-[14px] leading-relaxed text-text-primary transition-colors hover:bg-bg-tertiary"
                >
                  {s.lead} <span className="text-text-tertiary">[{s.value}]</span>
                  {s.tail ? ` ${s.tail}` : ''}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            <p className="mb-2 px-2 text-[13px] text-text-tertiary">
              {isLoading && !results
                ? 'Searching…'
                : `${results?.length ?? 0}${results?.length === 100 ? '+' : ''} ${results?.length === 1 ? 'result' : 'results'}`}
            </p>
            {results && results.length === 0 && (
              <p className="px-2 py-10 text-center text-sm text-text-tertiary">Nothing matches. Try fewer filters.</p>
            )}
            <ul>
              {results?.map((a) => {
                const Icon = typeIcon[a.asset_type] ?? ImageIcon
                return (
                  <li key={a.id}>
                    <Link
                      href={`/projects/${a.project_id}/assets/${a.id}`}
                      className="flex h-12 items-center gap-3 rounded-md border-b border-border/40 px-2 hover:border-transparent hover:bg-bg-hover"
                    >
                      <div className="flex h-7 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[3px] bg-bg-tertiary">
                        {a.thumbnail_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={a.thumbnail_url} alt="" className="h-full w-full object-cover" loading="lazy" />
                        ) : (
                          <Icon className="h-3.5 w-3.5 text-text-tertiary" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] text-text-primary">{a.name}</p>
                        <p className="truncate text-[11px] text-text-tertiary">{projectName.get(a.project_id) ?? ''}</p>
                      </div>
                      <Badge status={a.status} className="hidden sm:inline-flex" />
                      <span className="hidden w-28 shrink-0 text-right text-[12px] text-text-tertiary tabular-nums md:block">
                        {new Date(a.created_at).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' })}
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'h-7 rounded-full border px-3 text-[12px] transition-colors',
        active
          ? 'border-accent bg-accent/15 text-text-primary'
          : 'border-border text-text-secondary hover:border-border-focus hover:text-text-primary',
      )}
    >
      {children}
    </button>
  )
}

function FilterMenu({
  label,
  value,
  options,
  selected,
  onPick,
  onClear,
  keepOpen,
}: {
  label: string
  value?: string
  options: [string, string][]
  selected: (id: string) => boolean
  onPick: (id: string) => void
  onClear: () => void
  keepOpen?: boolean
}) {
  return (
    <DropdownMenu.Root>
      <div
        className={cn(
          'inline-flex h-7 items-center rounded-full border text-[12px] transition-colors',
          value ? 'border-accent bg-accent/15 text-text-primary' : 'border-border text-text-secondary hover:border-border-focus',
        )}
      >
        <DropdownMenu.Trigger className="inline-flex h-full items-center gap-1 pl-3 pr-2 outline-none">
          {label}
          {value && <span className="max-w-[12rem] truncate font-medium">: {value}</span>}
          {!value && <ChevronDown className="h-3 w-3" />}
        </DropdownMenu.Trigger>
        {value && (
          <button type="button" onClick={onClear} aria-label={`Clear ${label}`} className="pr-2 text-text-tertiary hover:text-text-primary">
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={6}
          className="z-50 min-w-[180px] rounded-lg border border-border bg-bg-elevated p-1 shadow-xl"
        >
          {options.map(([id, text]) => (
            <DropdownMenu.Item
              key={id}
              onSelect={(e) => {
                if (keepOpen) e.preventDefault()
                onPick(id)
              }}
              className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-[13px] text-text-secondary outline-none data-[highlighted]:bg-bg-hover data-[highlighted]:text-text-primary"
            >
              {text}
              {selected(id) && <Check className="h-3.5 w-3.5 text-accent" />}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function EmptyArt() {
  return (
    <svg width="112" height="76" viewBox="0 0 112 76" aria-hidden className="text-bg-tertiary">
      <rect x="0" y="0" width="100" height="28" rx="6" fill="currentColor" />
      <rect x="0" y="36" width="72" height="28" rx="6" fill="currentColor" />
      <circle cx="86" cy="50" r="16" fill="none" stroke="currentColor" strokeWidth="6" className="text-bg-hover" />
      <line x1="98" y1="62" x2="108" y2="72" stroke="currentColor" strokeWidth="6" strokeLinecap="round" className="text-bg-hover" />
    </svg>
  )
}

export default function SearchRoute() {
  return (
    <React.Suspense fallback={null}>
      <SearchPage />
    </React.Suspense>
  )
}
