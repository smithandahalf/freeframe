'use client'

/**
 * Script map (fork): where every scene of the chosen scripts plays in this
 * cut, read by Claude from the scripts and the cut's transcript. Built for a
 * first script plus reshoot or pickup pages that aren't numbered: each later
 * scene says whether it replaces an earlier one, adds to it, or is new.
 */
import * as React from 'react'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import useSWR from 'swr'
import { ArrowLeft, Loader2, Play, Sparkles } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useAiStatus } from '@/components/review/smart-cleanup'
import { cn, formatTimecode } from '@/lib/utils'

interface SceneRow {
  id: string
  script: string
  script_index: number
  n: number
  page: number
  heading: string
  characters: string[]
  status: 'in_cut' | 'partial' | 'not_in_cut' | 'unknown'
  start: number | null
  end: number | null
  relation: 'original' | 'replaces' | 'adds_to' | 'new' | null
  other: string | null
  confidence: number
  note: string
}

interface MapState {
  status: 'none' | 'running' | 'ready' | 'failed'
  scenes: SceneRow[]
  scripts?: string[]
  error?: string | null
}

const STATUS: Record<SceneRow['status'], { label: string; className: string }> = {
  in_cut: { label: 'In the cut', className: 'bg-emerald-500/15 text-emerald-300' },
  partial: { label: 'Partly', className: 'bg-amber-500/15 text-amber-300' },
  not_in_cut: { label: 'Not in the cut', className: 'bg-white/10 text-text-tertiary' },
  unknown: { label: 'Unsure', className: 'bg-white/10 text-text-tertiary' },
}
const RELATION: Record<string, string> = { replaces: 'Replaces', adds_to: 'Adds to', new: 'New scene' }
const SCRIPT_TINT = ['text-sky-300', 'text-violet-300', 'text-pink-300', 'text-amber-300', 'text-lime-300', 'text-cyan-300']

export default function ScriptMapPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const search = useSearchParams()
  const versionId = search.get('v') ?? ''
  const scriptIds = (search.get('s') ?? '').split(',').filter(Boolean)
  const key = versionId ? `/assets/${assetId}/versions/${versionId}/transcript/script-map` : null
  const { data: ai } = useAiStatus()
  const { data, mutate } = useSWR<MapState>(key, (k: string) => api.get<MapState>(k), {
    refreshInterval: (latest) => (latest?.status === 'running' ? 3000 : 0),
  })
  const [error, setError] = React.useState<string | null>(null)
  const [filter, setFilter] = React.useState<'all' | 'cut' | 'missing'>('all')
  const viewerHref = `/projects/${projectId}/assets/${assetId}`

  async function run() {
    if (!key) return
    setError(null)
    try {
      await mutate(await api.post<MapState>(key, { script_asset_ids: scriptIds }), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not start the script map.')
    }
  }

  const scenes = data?.scenes ?? []
  const inCut = scenes
    .filter((s) => (s.status === 'in_cut' || s.status === 'partial') && s.start !== null)
    .sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
  const missing = scenes.filter((s) => !(s.status === 'in_cut' || s.status === 'partial') || s.start === null)
  const rows = filter === 'cut' ? inCut : filter === 'missing' ? missing : [...inCut, ...missing]
  const scripts = data?.scripts ?? []

  return (
    <div className="ff-dock-room absolute inset-0 overflow-auto bg-bg-primary">
      <div className="mx-auto max-w-[1200px] px-6 py-5">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Link href={viewerHref} className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
            <ArrowLeft className="h-4 w-4" /> Back to video
          </Link>
          <div className="flex-1" />
          {ai?.enabled && (
            <Button size="sm" onClick={run} disabled={data?.status === 'running' || !scriptIds.length}>
              {data?.status === 'running' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}
              {data?.status === 'running' ? 'Mapping…' : data?.status === 'ready' ? 'Map again' : 'Map scenes'}
            </Button>
          )}
        </div>
        <h1 className="text-lg font-semibold text-text-primary">Script map</h1>
        <p className="mt-0.5 text-sm text-text-tertiary">
          Where each scene plays in this cut.{' '}
          {scripts.map((n, i) => (
            <span key={n} className={cn('mr-2', SCRIPT_TINT[i % SCRIPT_TINT.length])}>
              {String.fromCharCode(65 + i)}: {n}
            </span>
          ))}
        </p>
        {ai && !ai.enabled && (
          <p className="mt-4 text-sm text-text-tertiary">AI isn&apos;t set up on this server yet (ANTHROPIC_API_KEY).</p>
        )}
        {(error || data?.error) && <p className="mt-3 text-sm text-status-error">{error || data?.error}</p>}
        {data?.status === 'running' && (
          <p className="mt-6 text-sm text-text-tertiary">
            Claude is reading the scripts and the cut. This takes a minute or two for a feature.
          </p>
        )}
        {scenes.length > 0 && (
          <>
            <div className="mt-4 flex gap-1.5">
              {([['all', 'All scenes'], ['cut', `In the cut (${inCut.length})`], ['missing', `Not in the cut (${missing.length})`]] as const).map(([v, l]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setFilter(v)}
                  className={cn('rounded-full px-3 py-1 text-xs', filter === v ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover')}
                >
                  {l}
                </button>
              ))}
            </div>
            <ul className="mt-3 divide-y divide-border rounded-xl border border-border">
              {rows.map((s) => {
                const st = STATUS[s.status]
                return (
                  <li key={s.id} className="flex items-start gap-3 px-4 py-3">
                    <span className={cn('w-10 shrink-0 font-mono text-xs', SCRIPT_TINT[s.script_index % SCRIPT_TINT.length])}>{s.id}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-text-primary">{s.heading}</span>
                        <span className="text-[11px] text-text-tertiary">p.{s.page}</span>
                        {s.relation && s.relation !== 'original' && (
                          <span className="rounded-full bg-violet-500/15 px-2 py-0.5 text-[11px] text-violet-300">
                            {RELATION[s.relation]}
                            {s.other ? ` ${s.other}` : ''}
                          </span>
                        )}
                        <span className={cn('rounded-full px-2 py-0.5 text-[11px]', st.className)}>{st.label}</span>
                        {s.confidence < 0.6 && <span className="text-[11px] text-amber-400/80">unsure</span>}
                      </div>
                      {s.characters.length > 0 && (
                        <p className="mt-0.5 truncate text-[11px] text-text-tertiary">{s.characters.join(', ')}</p>
                      )}
                      {s.note && <p className="mt-1 text-xs text-text-secondary">{s.note}</p>}
                    </div>
                    {s.start !== null && (
                      <Link
                        href={`${viewerHref}?t=${s.start.toFixed(1)}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-mono text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                        title="Play this scene"
                      >
                        <Play className="h-3 w-3" />
                        {formatTimecode(s.start)}
                        {s.end !== null && ` – ${formatTimecode(s.end)}`}
                      </Link>
                    )}
                  </li>
                )
              })}
            </ul>
          </>
        )}
        {data?.status !== 'running' && scenes.length === 0 && ai?.enabled && (
          <p className="mt-6 text-sm text-text-tertiary">
            Map the scenes of {scriptIds.length} script{scriptIds.length === 1 ? '' : 's'} onto this cut. Scenes don&apos;t
            need numbers; the first script you picked is treated as the original.
          </p>
        )}
      </div>
    </div>
  )
}
