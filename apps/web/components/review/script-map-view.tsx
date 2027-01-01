'use client'

import { matchWords } from '@/lib/tool-search'

/**
 * Script map (fork): where every scene of the chosen scripts plays in this
 * cut, read by Claude from the scripts and the cut's transcript. Built for a
 * first script plus reshoot or pickup pages that aren't numbered: each later
 * scene says whether it replaces an earlier one, adds to it, or is new.
 */
import { useSceneIdentity } from '@/hooks/use-scene-identity'
import { SceneEvidence } from '@/components/editorial/scene-evidence'
import * as React from 'react'
import { useToolValue } from '@/hooks/use-tool-value'
import { useReviewStore } from '@/stores/review-store'
import Link from 'next/link'
import useSWR from 'swr'
import { ArrowLeft, Loader2, Play, Sparkles } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useAiStatus } from '@/components/review/smart-cleanup'
import { cn, formatTimecode } from '@/lib/utils'

import { roleFromName, scriptSelection, stepText, type MapState, type SceneRow } from '@/lib/script-map'

const STATUS: Record<SceneRow['status'], { label: string; className: string }> = {
  in_cut: { label: 'In the cut', className: 'bg-emerald-500/15 text-emerald-300' },
  partial: { label: 'Partly', className: 'bg-amber-500/15 text-amber-300' },
  not_in_cut: { label: 'Not in the cut', className: 'bg-white/10 text-text-tertiary' },
  unknown: { label: 'Unsure', className: 'bg-white/10 text-text-tertiary' },
}
const RELATION: Record<string, string> = { replaces: 'Replaces', adds_to: 'Adds to', new: 'New scene' }
const SCRIPT_TINT = ['text-sky-300', 'text-violet-300', 'text-pink-300', 'text-amber-300', 'text-lime-300', 'text-cyan-300']

interface MapProps {
  projectId: string
  assetId: string
  versionId: string
  scriptIds: string[]
  close?: () => void
}

export function ScriptMapView({ projectId, assetId, versionId, scriptIds, close }: MapProps) {
  const seek = useReviewStore(state => state.seekTo)
  const key = versionId ? `/assets/${assetId}/versions/${versionId}/transcript/script-map` : null
  const { data: ai } = useAiStatus()
  const { data, mutate } = useSWR<MapState>(key, (k: string) => api.get<MapState>(k), {
    dedupingInterval: 2800,
    refreshInterval: (latest) => (latest?.status === 'running' ? 3000 : 0),
  })
  const [error, setError] = React.useState<string | null>(null)
  const [search,setSearch] = useToolValue(key && key+'/search','')
  const [filter, setFilter] = useToolValue<'all' | 'cut' | 'missing'>(key,'all')
  const viewerHref = `/projects/${projectId}/assets/${assetId}`

  const back = viewerHref + '?panel=transcript' + (versionId ? '&version=' + encodeURIComponent(versionId) : '')
  const multiple = scriptIds.length > 1
  const { data: documents } = useSWR<{ id: string; name: string }[]>(multiple ? `/projects/${projectId}/assets` : null,
    (url: string) => api.get<{ id: string; name: string }[]>(url))
  const { data: written } = useSWR<{ id: string; title: string }[]>(multiple ? `/projects/${projectId}/screenplays` : null,
    (url: string) => api.get<{ id: string; title: string }[]>(url))
  const [selected, setSelected] = React.useState('')
  const [changes, setChanges] = React.useState<Record<string, string>>({})
  const saved = data?.script_ids?.length === scriptIds.length && scriptIds.every(id => data?.script_ids?.includes(id))
  const name = (id: string) => documents?.find(d => d.id === id)?.name ?? written?.find(d => d.id === id)?.title
    ?? data?.scripts?.[data?.script_ids?.indexOf(id) ?? -1] ?? id
  // As it was last mapped, else as the names suggest: a script called Pickups isn't the original.
  const original = scriptIds.includes(selected) ? selected
    : (saved && data?.script_ids?.[0]) || scriptIds.find(id => !roleFromName(name(id))) || scriptIds[0]
  const roles: Record<string, string> = {}
  for (const id of scriptIds) {
    const said = roleFromName(name(id))
    if (said) roles[id] = said
  }
  for (const [i, id] of (data?.script_ids ?? []).entries()) {
    if (saved && i && data?.roles?.[i]) roles[id] = data.roles[i]
  }
  const selection = scriptSelection(scriptIds, original, { ...roles, ...changes })
  const same = saved && selection.script_asset_ids.every((id, i) => data?.script_ids?.[i] === id && data?.roles?.[i] === selection.roles[i])
  const canResume = same && !!data?.completed && data.completed < (data.total ?? 0)
  const again = same && data?.status === 'ready' && !canResume
  const [starting, setStarting] = React.useState(false)
  const busy = starting || data?.status === 'running'

  async function run() {
    if (!key) return
    setStarting(true)
    setError(null)
    try {
      await mutate(await api.post<MapState>(key, again ? { ...selection, fresh: true } : selection), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'Could not start the script map.')
    } finally {
      setStarting(false)
    }
  }

  const { resolve: identify, hasShots, continuity } = useSceneIdentity(projectId, assetId, data?.scenes?.length ? versionId : null)
  const identities = React.useMemo(() => new Map((data?.scenes ?? []).map(s => [
    s.id, (s.status === 'in_cut' || s.status === 'partial') && s.start != null && s.end != null
      ? identify({ start: s.start, end: s.end }) : null,
  ])), [data, identify])
  const hints = [...identities.values()].filter(m => m?.source === 'AAF' && m.number).length
  const scenes = data?.scenes ?? []
  const inCut = scenes
    .filter((s) => (s.status === 'in_cut' || s.status === 'partial') && s.start !== null)
    .sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
  const missing = scenes.filter((s) => !(s.status === 'in_cut' || s.status === 'partial') || s.start === null)
  const filtered = filter === 'cut' ? inCut : filter === 'missing' ? missing : [...inCut, ...missing]
  const matches = matchWords(search)
  const rows = search.trim() ? filtered.filter(s=>matches([s.id,s.heading,s.script,s.characters?.join(' '),s.note,identities.get(s.id)?.number])) : filtered
  const scripts = data?.scripts ?? []
  const current = useReviewStore(state => close ? inCut.find(scene =>
    scene.start != null && scene.end != null && scene.start <= state.playheadTime && state.playheadTime < scene.end
  )?.id : undefined)

  return (
    <div className={close ? 'min-h-0 flex-1 overflow-auto [overflow-wrap:anywhere]' : 'ff-dock-room absolute inset-0 overflow-auto bg-bg-primary'}>
      <div className={close ? 'p-3' : 'mx-auto max-w-[1200px] px-6 py-5'}>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          {close ? (
            <button type="button" onClick={close} className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
              <ArrowLeft className="h-4 w-4" /> Transcript
            </button>
          ) : <Link href={back} className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
            <ArrowLeft className="h-4 w-4" /> Back to video
          </Link>}
          <div className="flex-1" />
          {ai?.enabled && (
            <Button size="sm" onClick={run} disabled={busy || !scriptIds.length || scriptIds.length > 6}>
              {data?.status === 'running' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}
              {data?.status === 'running' ? 'Mapping…' : canResume ? 'Resume mapping' : again ? 'Map again' : 'Map scenes'}
            </Button>
          )}
        </div>
        <h1 className="text-lg font-semibold text-text-primary">Script map</h1>
        <p className="mt-0.5 text-sm text-text-tertiary">
          Where each scene plays in this cut.{' '}
          {scripts.map((n, i) => (
            <span key={i} className={cn('mr-2', SCRIPT_TINT[i % SCRIPT_TINT.length])}>
              {String.fromCharCode(65 + i)}: {n}{i < scripts.length - 1 && ' · '}
            </span>
          ))}
        </p>
        {multiple && ai?.enabled && (
          <fieldset disabled={busy} className="mt-4 block w-full min-w-0 rounded-lg border border-border p-3 text-sm">
            <legend className="w-auto whitespace-nowrap px-1">Scripts for this run</legend>
            <label className="flex min-w-0 flex-wrap items-center gap-2">Original screenplay
              <select className="min-w-0 max-w-full flex-auto rounded bg-bg-tertiary p-1" value={original} onChange={e => setSelected(e.target.value)}>
                {scriptIds.map(id => <option key={id} value={id}>{name(id)}</option>)}
              </select>
            </label>
            {selection.script_asset_ids.slice(1).map((id, i) => (
              <label key={id} className="mt-2 flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0">{String.fromCharCode(66 + i)} · {name(id)}</span>
                <select className="min-w-0 max-w-full flex-auto rounded bg-bg-tertiary p-1" value={selection.roles[i+1]}
                  onChange={e => setChanges({ ...changes, [id]: e.target.value })}>
                  <option value="additional">Additional scenes</option>
                  <option value="pickups">Pickups</option>
                  <option value="reshoots">Reshoots</option>
                  <option value="revision">Revision</option>
                </select>
              </label>
            ))}
            {scriptIds.length > 6 && <p>Select up to six scripts in Transcript.</p>}
          </fieldset>
        )}
        {ai && !ai.enabled && (
          <p className="mt-4 text-sm text-text-tertiary">AI isn&apos;t set up on this server yet (ANTHROPIC_API_KEY).</p>
        )}
        {(error || data?.error) && <p className="mt-3 text-sm text-status-error">{error || data?.error}</p>}
        {data?.status === 'failed' && !!data.completed && (
          <p className="mt-1 text-sm text-text-tertiary">{data.completed} of {data.total} scenes are saved. Resume to do only the rest.</p>
        )}
        {data?.status === 'running' && (
          <div data-workspace-job="Script Map" className="mt-6 text-sm text-text-tertiary" role="status">
            Mapping scenes… {data.total ? `${data.completed ?? 0} of ${data.total} answered` : ''}
            {data.step ? `, ${stepText(data.step)}` : ''}
            {!!data.total && (
              <div className="mt-2 h-1 max-w-md overflow-hidden rounded-full bg-bg-tertiary">
                <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${(100 * (data.completed ?? 0)) / data.total}%` }} />
              </div>
            )}
          </div>
        )}
        {scenes.length > 0 && (
          <>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {([['all', 'All scenes'], ['cut', `In the cut (${inCut.length})`], ['missing', `Unplaced or unsure (${missing.length})`]] as const).map(([v, l]) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={filter===v}
                  onClick={() => setFilter(v)}
                  className={cn('rounded-full px-3 py-1 text-xs', filter === v ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover')}
                >
                  {l}
                </button>
              ))}
              <input type="search" value={search} aria-label="Search mapped scenes" placeholder="Scene, cast or script"
                onChange={e=>setSearch(e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-border bg-bg-secondary px-2 py-1 text-xs text-text-primary"/>
              {search && <button type="button" className="text-xs text-accent" onClick={()=>setSearch('')}>{rows.length} found · Clear</button>}
            </div>
            {hasShots && <p className="mt-2 text-xs text-text-secondary">
              {hints ? `AAF suggests numbers for ${hints} placed scene${hints === 1 ? '' : 's'}.` : 'No additional AAF scene numbers found.'}
              {' '}Expand a label to review clips. Confirm numbers in{' '}
              <Link className="text-accent underline" href={viewerHref + '/continuity?review=1&sheetVersion=' + encodeURIComponent(versionId)}>Continuity</Link>.
            </p>}
            <ul className="mt-3 divide-y divide-border rounded-xl border border-border">
              {rows.map((s) => {
                const st = STATUS[s.status]
                const match = identities.get(s.id)
                // Show editorial context alongside the source heading. Do not
                // turn approximate overlaps into changes to the script map.
                const start=s.start, end=s.end
                const nearby = start!=null && end!=null && end>start && (s.status==='in_cut'||s.status==='partial')
                  ? continuity?.filter(r=>Math.min(end,r.end)-Math.max(start,r.start)>=(end-start)*0.7) : null
                const row=nearby?.length===1?nearby[0]:null
                const timing=row && start!=null && end!=null && (Math.abs(row.start-start)>0.001 || Math.abs(row.end-end)>0.001)
                const corrected=row && [row.by?.location,row.by?.description,row.by?.int_ext,row.by?.dn].includes('you')
                return (
                  <li key={s.id} aria-current={current === s.id ? 'time' : undefined}
                    className={cn('flex items-start gap-3 p-3', close && 'flex-wrap', current === s.id && 'bg-accent-muted ring-1 ring-inset ring-accent/50')}>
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
                      <SceneEvidence match={match} />
                      {row && timing && (close ?
                        <button type="button" className="mt-1 block text-xs text-accent hover:underline" onClick={()=>seek(row.start,false,true)}>
                          Continuity range · {formatTimecode(row.start)} – {formatTimecode(row.end)}
                        </button> :
                        <Link className="mt-1 block text-xs text-accent hover:underline" href={back+'&t='+row.start}>
                          Continuity range · {formatTimecode(row.start)} – {formatTimecode(row.end)}
                        </Link>)}
                      {corrected && <p className="mt-1 text-xs text-text-secondary">
                        Continuity · {formatTimecode(row.start)} · {[row.int_ext,row.location,row.dn,row.description].filter(Boolean).join(' ')}
                      </p>}
                      {s.characters.length > 0 && (
                        <p className="mt-0.5 truncate text-[11px] text-text-tertiary">{s.characters.join(', ')}</p>
                      )}
                      {s.note && <p className="mt-1 text-xs text-text-secondary">{s.note}</p>}
                    </div>
                    {start != null && (close ? (
                      <button type="button" className="inline-flex w-full items-center gap-1 pl-12 font-mono text-xs text-accent hover:underline"
                        onClick={() => seek(start, false, true)} aria-label={`Play scene ${s.id} at ${formatTimecode(start)}`}>
                        <Play className="h-3 w-3" />
                        {formatTimecode(start)}{end != null && ` – ${formatTimecode(end)}`}
                      </button>
                    ) : (
                      <Link
                        href={`${back}&t=${start}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-mono text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                        title="Play this scene"
                      >
                        <Play className="h-3 w-3" />
                        {formatTimecode(start)}
                        {s.end !== null && ` – ${formatTimecode(s.end)}`}
                      </Link>
                    ))}
                  </li>
                )
              })}
            </ul>
          </>
        )}
        {data?.status !== 'running' && scenes.length === 0 && ai?.enabled && (
          <p className="mt-6 text-sm text-text-tertiary">
            Map the scenes of {scriptIds.length} script{scriptIds.length === 1 ? '' : 's'} onto this cut. Scenes don&apos;t
            need numbers. The original screenplay is script A.
          </p>
        )}
      </div>
    </div>
  )
}
