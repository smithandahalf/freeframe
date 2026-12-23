'use client'

import { TrackerPicture } from '@/components/editorial/workspace-player'
import type { MarkPlayerHandle } from '@/components/editorial/mark-player'

/**
 * Conform check (fork): does the online match the locked cut? Bring the
 * online editor's AAF (clip by clip: source, source timecode, speed) or a
 * render of the online (frame by frame at every shot). Each issue links to
 * the cut at that moment and can go to Avid as a green marker.
 */
import { usePlayheadRows } from '@/hooks/use-playhead-rows'
import { playheadKey } from '@/lib/playhead'
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { CheckCircle2, FileVideo, Loader2, ScanEye, Trash2, Upload } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { timecode } from '@/lib/cue-sheet'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import { AvidMarkersButton } from '@/components/editorial/avid-markers-button'
import { VfxThumb } from '@/components/editorial/vfx-thumb'

type Issue = {
  kind: 'slip' | 'source' | 'speed' | 'missing' | 'extra' | 'picture'
  in: number
  out: number
  rec?: number
  clip: string
  expected?: string
  found?: string
  frames?: number
  score?: number
  t?: number
  t_other?: number | null
}
type Check = {
  id: string
  kind: 'list' | 'picture'
  label: string
  status: 'queued' | 'running' | 'done' | 'failed'
  progress: number
  error: string
  result: { issues?: Issue[]; checked?: number; notes?: string[]; fps?: number; start_frame?: number; frame_offset?: number; offset_frames?: number }
  version_id: string | null
  other_asset_id: string | null
  other_version_id: string | null
  created_at: string | null
}
type Data = { checks: Check[]; import: { file_name: string; fps: number; start_frame: number; picture: number; frame_offset: number | null } | null }
type Version = { id: string; version_number: number; processing_status: string; files?: { original_filename?: string }[] }

const WHAT: Record<Issue['kind'], string> = {
  slip: 'Slipped',
  source: 'Wrong source',
  speed: 'Different speed',
  missing: 'Missing',
  extra: 'Extra',
  picture: "Picture doesn't match",
}
const TONE: Record<Issue['kind'], string> = {
  slip: 'text-amber-300',
  source: 'text-red-400',
  speed: 'text-amber-300',
  missing: 'text-red-400',
  extra: 'text-sky-300',
  picture: 'text-red-400',
}

export default function ConformPage({ params }: { params: Promise<{ id: string; assetId: string }> }) {
  const { id: projectId, assetId } = React.use(params)
  useTrackerCrumbs(projectId)
  const { data: asset } = useSWR<{ id: string; name: string; latest_version?: { id: string } }>(`/assets/${assetId}`, (k: string) => api.get<{ id: string; name: string }>(k))
  const { data, mutate } = useSWR<Data>(`/assets/${assetId}/conform`, (k: string) => api.get<Data>(k), {
    // Every few seconds while a check is running.
    refreshInterval: (d?: Data) => (d?.checks.some((c) => c.status === 'queued' || c.status === 'running') ? 2500 : 0),
  })
  const checks = data?.checks ?? []
  const [open, setOpen] = React.useState<string | null>(null)
  const monitor = React.useRef<MarkPlayerHandle>(null)
  const shown = checks.find((c) => c.id === open) ?? checks[0] ?? null
  const rate = shown?.result?.fps || data?.import?.fps || 24
  const base = (shown?.result?.start_frame ?? data?.import?.start_frame ?? 0) - (shown?.result?.frame_offset ?? data?.import?.frame_offset ?? 0)
  const spans = (shown?.result?.issues ?? []).map((i,n) => ({
    id: String(n), label: WHAT[i.kind], t_in: i.t ?? (i.in - base) / rate,
    t_out: (i.t ?? (i.in - base) / rate) + Math.max(1, i.out - i.in) / rate,
  }))
  const [error, setError] = React.useState<string | null>(null)

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
        <TrackerPicture player={monitor} assetId={assetId} versionId={shown ? shown.version_id ?? undefined : asset?.latest_version?.id}
          fps={rate} tc={t => timecode(base + Math.floor(t * rate), rate)}
          picked={null} ranges={spans}
          onPick={id => { monitor.current?.video()?.pause(); monitor.current?.seek(spans[Number(id)].t_in + 0.5 / rate) }}>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <ScanEye className="h-5 w-5 text-text-tertiary" />
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold text-text-primary">Conform check</h1>
          <p className="truncate text-sm text-text-tertiary">
            Is the online the same as{' '}
            <Link href={`/projects/${projectId}/assets/${assetId}`} className="text-text-secondary hover:underline">
              {asset?.name ?? 'the cut'}
            </Link>
            ?
          </p>
        </div>
        <AvidMarkersButton assetId={assetId} name={asset?.name} />
      </div>

      {error && <p className="mb-3 rounded-md bg-status-error/10 px-3 py-2 text-sm text-status-error">{error}</p>}

      <div className="grid gap-4 md:grid-cols-2">
        <ListCard assetId={assetId} data={data} onDone={(c) => { void mutate(); setOpen(c.id) }} onError={setError} />
        <PictureCard assetId={assetId} projectId={projectId} onDone={(c) => { void mutate(); setOpen(c.id) }} onError={setError} />
      </div>

        </TrackerPicture>
      {checks.length > 0 && (
        <div className="mt-6 flex flex-wrap gap-2">
          {checks.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setOpen(c.id)}
              className={cn(
                'inline-flex max-w-xs items-center gap-1.5 rounded-full border px-3 py-1 text-xs',
                shown?.id === c.id ? 'border-accent/60 bg-accent/10 text-text-primary' : 'border-border text-text-secondary hover:bg-bg-hover',
              )}
            >
              {c.kind === 'list' ? <Upload className="h-3 w-3" /> : <FileVideo className="h-3 w-3" />}
              <span className="truncate">{c.label}</span>
              <span className="shrink-0 text-text-tertiary">
                {c.status === 'done' ? `${c.result.issues?.length ?? 0}` : c.status === 'failed' ? 'failed' : `${Math.round(c.progress * 100)}%`}
              </span>
            </button>
          ))}
        </div>
      )}

      {shown && <Result key={shown.id} check={shown} projectId={projectId} assetId={assetId} onDelete={() => void mutate()} />}
    </div>
  )
}

function ListCard({ assetId, data, onDone, onError }: { assetId: string; data?: Data; onDone: (c: Check) => void; onError: (e: string | null) => void }) {
  const input = React.useRef<HTMLInputElement>(null)
  const [busy, setBusy] = React.useState(false)
  const imp = data?.import
  const send = async (f: File) => {
    setBusy(true)
    onError(null)
    try {
      const fd = new FormData()
      fd.append('file', f)
      onDone(await api.upload<Check>(`/assets/${assetId}/conform/list`, fd))
    } catch (e) {
      onError(e instanceof ApiError ? e.detail : "Couldn't read that AAF")
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }
  return (
    <div className="rounded-xl border border-border bg-bg-secondary p-4">
      <p className="text-sm font-semibold text-text-primary">The online&apos;s AAF</p>
      <p className="mt-1 text-xs leading-relaxed text-text-tertiary">
        From the online editor (Resolve, Avid, Baselight), exported as AAF with the video tracks and no media. Every frame is checked for the same source, the same source timecode and the same speed as your cut.
      </p>
      <p className="mt-2 text-xs text-text-secondary">
        {imp ? (imp.picture ? `Against: ${imp.file_name}` : 'Your cut’s AAF has no picture tracks: import it again with video tracks.') : 'Import your cut’s AAF first (VFX tracker or Changes).'}
      </p>
      <input ref={input} type="file" accept=".aaf" hidden onChange={(e) => e.target.files?.[0] && void send(e.target.files[0])} />
      <Button size="sm" className="mt-3" disabled={busy || !imp?.picture} onClick={() => input.current?.click()}>
        {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Upload className="mr-1.5 h-3.5 w-3.5" />}
        Check an AAF
      </Button>
    </div>
  )
}

function PictureCard({ assetId, projectId, onDone, onError }: { assetId: string; projectId: string; onDone: (c: Check) => void; onError: (e: string | null) => void }) {
  const { data: versions } = useSWR<Version[]>(`/assets/${assetId}/versions`, (k: string) => api.get<Version[]>(k))
  const ready = (versions ?? []).filter((v) => v.processing_status === 'ready').sort((a, b) => b.version_number - a.version_number)
  const [cutV, setCutV] = React.useState('')
  const [source, setSource] = React.useState('') // "v:<version>" (this asset) or "a:<asset>"
  const [q, setQ] = React.useState('')
  const [offset, setOffset] = React.useState(0)
  const [busy, setBusy] = React.useState(false)
  const { data: found } = useSWR<{ id: string; name: string; asset_type: string }[]>(
    q.trim() ? `/projects/${projectId}/chat/items?q=${encodeURIComponent(q.trim())}` : null,
    (k: string) => api.get<{ id: string; name: string; asset_type: string }[]>(k),
  )
  const videos = (found ?? []).filter((a) => a.asset_type === 'video' && a.id !== assetId)
  const cut = cutV || ready[0]?.id || ''
  const [picked, setPicked] = React.useState<{ id: string; name: string } | null>(null)
  const start = async () => {
    setBusy(true)
    onError(null)
    try {
      const body = source.startsWith('v:')
        ? { version_id: cut, other_asset_id: assetId, other_version_id: source.slice(2), offset_frames: offset }
        : { version_id: cut, other_asset_id: picked?.id, offset_frames: offset }
      onDone(await api.post<Check>(`/assets/${assetId}/conform/picture`, body))
    } catch (e) {
      onError(e instanceof ApiError ? e.detail : "Couldn't start the check")
    } finally {
      setBusy(false)
    }
  }
  const canStart = !!cut && (source.startsWith('v:') ? source.slice(2) !== cut : !!picked)
  const sel = 'w-full rounded-md border border-border bg-bg-tertiary px-2 py-1 text-xs text-text-primary'
  return (
    <div className="rounded-xl border border-border bg-bg-secondary p-4">
      <p className="text-sm font-semibold text-text-primary">A render of the online</p>
      <p className="mt-1 text-xs leading-relaxed text-text-tertiary">
        Upload the online&apos;s render to this project (or stack it on the cut), then compare: two frames from every shot are matched by eye, with a look either side for a slip. Colour and titles don&apos;t count; a different shot does.
      </p>
      <div className="mt-3 grid gap-2 text-xs text-text-secondary">
        <label className="grid gap-1">
          Cut
          <select value={cut} onChange={(e) => setCutV(e.target.value)} className={sel}>
            {ready.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.version_number} {v.files?.[0]?.original_filename ? `· ${v.files[0].original_filename}` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          Render
          <select value={source.startsWith('v:') ? source : 'a'} onChange={(e) => setSource(e.target.value === 'a' ? '' : e.target.value)} className={sel}>
            <option value="a">Another video in this project…</option>
            {ready.filter((v) => v.id !== cut).map((v) => (
              <option key={v.id} value={`v:${v.id}`}>
                This cut, v{v.version_number} {v.files?.[0]?.original_filename ? `· ${v.files[0].original_filename}` : ''}
              </option>
            ))}
          </select>
        </label>
        {!source.startsWith('v:') && (
          <div>
            {picked ? (
              <p className="flex items-center gap-2 text-text-primary">
                <FileVideo className="h-3.5 w-3.5 text-text-tertiary" />
                <span className="min-w-0 flex-1 truncate">{picked.name}</span>
                <button type="button" onClick={() => setPicked(null)} className="text-text-tertiary hover:text-text-primary">
                  change
                </button>
              </p>
            ) : (
              <>
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find the render by name" className={sel} />
                {videos.length > 0 && (
                  <div className="mt-1 max-h-36 overflow-y-auto rounded-md border border-border">
                    {videos.map((a) => (
                      <button key={a.id} type="button" onClick={() => setPicked(a)} className="block w-full truncate px-2 py-1 text-left hover:bg-bg-hover">
                        {a.name}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
        <label className="flex items-center gap-2">
          Render runs
          <input type="number" value={offset} onChange={(e) => setOffset(Math.round(Number(e.target.value) || 0))} className="w-20 rounded-md border border-border bg-bg-tertiary px-2 py-1 text-xs text-text-primary" />
          frames late (− early). Usually 0: renders line up by their timecode.
        </label>
      </div>
      <Button size="sm" className="mt-3" disabled={busy || !canStart} onClick={() => void start()}>
        {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <ScanEye className="mr-1.5 h-3.5 w-3.5" />}
        Compare the picture
      </Button>
    </div>
  )
}

function Result({ check, projectId, assetId, onDelete }: { check: Check; projectId: string; assetId: string; onDelete: () => void }) {
  const r = check.result
  const fps = r.fps || 24
  const issues = r.issues ?? []
  // The issues at the universal playhead (fork), marked, in this cut's frames.
  const markRef = React.useRef<HTMLDivElement>(null)
  const { live: playLive } = usePlayheadRows({
    playKey: playheadKey(assetId, check.version_id),
    rows: issues.map((i) => ({ in: i.in, out: Math.max(i.out, i.in + 1) })),
    frameAt: (t) => (r.start_frame ?? 0) - (r.frame_offset ?? 0) + Math.floor(t * fps + 1e-6),
    listRef: markRef,
    rowSelector: (n) => `[data-issue-row="${n}"]`,
  })
  const counts = issues.reduce((a, i) => ({ ...a, [i.kind]: (a[i.kind] ?? 0) + 1 }), {} as Record<string, number>)
  const tOf = (i: Issue) => (i.t != null ? i.t : (i.in - (r.start_frame ?? 0) + (r.frame_offset ?? 0)) / fps)
  const remove = async () => {
    if (!window.confirm('Delete this check?')) return
    await api.delete(`/conform/${check.id}`)
    onDelete()
  }
  return (
    <div className="mt-4 rounded-xl border border-border bg-bg-secondary">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <p className="min-w-0 flex-1 truncate text-sm font-semibold text-text-primary">{check.label}</p>
        {check.status === 'done' && (
          <span className="text-xs text-text-tertiary">
            {r.checked ?? 0} {check.kind === 'list' ? 'stretches' : 'frames'} checked
            {Object.entries(counts).map(([k, n]) => (
              <span key={k} className={cn('ml-2', TONE[k as Issue['kind']])}>
                {n} {WHAT[k as Issue['kind']].toLowerCase()}
              </span>
            ))}
          </span>
        )}
        <button type="button" aria-label="Delete check" onClick={() => void remove()} className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-status-error">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
      {(check.status === 'queued' || check.status === 'running') && (
        <div className="px-4 py-6">
          <p className="flex items-center gap-2 text-sm text-text-secondary">
            <Loader2 className="h-4 w-4 animate-spin" /> {check.status === 'queued' ? 'Waiting to start…' : `Comparing… ${Math.round(check.progress * 100)}%`}
          </p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-bg-tertiary">
            <div className="h-full bg-accent transition-all" style={{ width: `${Math.round(check.progress * 100)}%` }} />
          </div>
        </div>
      )}
      {check.status === 'failed' && <p className="px-4 py-4 text-sm text-status-error">{check.error || 'The check failed'}</p>}
      {check.status === 'done' && (
        <>
          {(r.notes ?? []).map((n) => (
            <p key={n} className="border-b border-border px-4 py-2 text-xs text-amber-300/90">
              {n}
            </p>
          ))}
          {issues.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-6 text-sm text-emerald-400">
              <CheckCircle2 className="h-4 w-4" /> It matches the cut.
            </p>
          ) : (
            <div ref={markRef}>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-text-tertiary">
                  <th className="px-4 py-2 font-medium">Where</th>
                  {check.kind === 'picture' && <th className="px-2 py-2 font-medium">Cut · Render</th>}
                  <th className="px-2 py-2 font-medium">Clip</th>
                  <th className="px-2 py-2 font-medium">What</th>
                </tr>
              </thead>
              <tbody>
                {issues.map((i, n) => (
                  <tr key={n} data-issue-row={n} className={cn('border-b border-border/60 last:border-0 hover:bg-white/[0.02]', playLive.includes(n) && 'shadow-[inset_2px_0_0_var(--accent)]')}>
                    <td className="whitespace-nowrap px-4 py-2 font-mono text-xs">
                      <Link href={`/projects/${projectId}/assets/${assetId}?t=${tOf(i).toFixed(3)}`} className="text-accent hover:underline">
                        {timecode(i.in, fps)}
                      </Link>
                      <span className="block text-text-tertiary">{(i.out - i.in)} fr</span>
                    </td>
                    {check.kind === 'picture' && (
                      <td className="px-2 py-2">
                        <div className="flex gap-1">
                          <VfxThumb assetId={assetId} versionId={check.version_id ?? undefined} seconds={i.t ?? 0} className="h-12 w-20" />
                          {i.t_other != null && check.other_asset_id && (
                            <VfxThumb assetId={check.other_asset_id} versionId={check.other_version_id ?? undefined} seconds={i.t_other} className="h-12 w-20" />
                          )}
                        </div>
                      </td>
                    )}
                    <td className="max-w-[14rem] truncate px-2 py-2 text-text-secondary" title={i.clip}>
                      {i.clip}
                    </td>
                    <td className="px-2 py-2">
                      <span className={TONE[i.kind]}>{WHAT[i.kind]}</span>
                      {i.kind === 'slip' && i.frames != null && (
                        <span className="text-text-secondary">
                          {' '}
                          by {Math.abs(i.frames)} fr {i.frames > 0 ? 'late' : 'early'}
                        </span>
                      )}
                      {(i.expected || i.found) && (
                        <span className="block text-xs text-text-tertiary">
                          cut: {i.expected ?? '—'} · online: {i.found ?? '—'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </>
      )}
    </div>
  )
}
