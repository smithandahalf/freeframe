'use client'

/** A script's scene list (fork, its breakdown): its scenes, with a summary,
 *  story day and notes for each, before there's any footage. Numbers and
 *  headings can be set over the script's, and scenes the script doesn't
 *  have (pickups, inserts) added. Continuity shows it in every cut built
 *  from the script. */
import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { ArrowLeft, Loader2, Plus, Sparkles, Trash2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'

type Row = {
  key: string
  number: string
  heading: string
  dn: string
  page: number | null
  eighths: number
  characters: string[]
  action: string
  /** Added by hand (fork), not in the script. */
  added?: boolean
  edit: { summary?: string; story_day?: string; notes?: string; number?: string; heading?: string }
}
type Breakdown = { script: string; rows: Row[]; ai: boolean; pages: number }

/** Columns you can drag wider or narrower (fork), remembered in this browser. */
type Resizable = 'scene' | 'summary' | 'notes'
const WIDTHS: Record<Resizable, number> = { scene: 320, summary: 300, notes: 260 }
const WIDTHS_KEY = 'freeframe.sceneList.widths'

function savedWidths(): Record<Resizable, number> {
  if (typeof window === 'undefined') return WIDTHS
  try {
    return { ...WIDTHS, ...JSON.parse(window.localStorage.getItem(WIDTHS_KEY) || '{}') }
  } catch {
    return WIDTHS
  }
}

/** The drag handle on a column's right edge; double-click puts it back. */
function ColumnGrip({ width, onWidth, label }: { width: number; onWidth: (w: number, done: boolean) => void; label: string }) {
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize the ${label} column`}
      title="Drag to resize · double-click to reset"
      onPointerDown={(e) => {
        e.preventDefault()
        const x0 = e.clientX
        const el = e.currentTarget
        el.setPointerCapture(e.pointerId)
        const move = (ev: PointerEvent) => onWidth(Math.max(120, Math.min(900, width + ev.clientX - x0)), false)
        const up = (ev: PointerEvent) => {
          onWidth(Math.max(120, Math.min(900, width + ev.clientX - x0)), true)
          el.removeEventListener('pointermove', move)
          el.removeEventListener('pointerup', up)
        }
        el.addEventListener('pointermove', move)
        el.addEventListener('pointerup', up)
      }}
      onDoubleClick={() => onWidth(-1, true)}
      className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none select-none after:absolute after:inset-y-1 after:left-1/2 after:w-px after:bg-border hover:after:bg-accent"
    />
  )
}

/** 11 eighths → "1 3/8" */
function pages(eighths: number) {
  const whole = Math.floor(eighths / 8)
  const rest = eighths % 8
  return [whole ? String(whole) : '', rest ? `${rest}/8` : ''].filter(Boolean).join(' ') || '0'
}

export default function BreakdownPage({ params }: { params: Promise<{ id: string; sid: string }> }) {
  const { id: projectId, sid } = React.use(params)
  const { user, isSuperAdmin } = useAuthStore()
  const { data: members } = useSWR<{ user_id: string; role: string }[]>(`/projects/${projectId}/members`, (k: string) => api.get<{ user_id: string; role: string }[]>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const canEdit = role === 'owner' || role === 'editor'
  const key = `/projects/${projectId}/scripts/${sid}/breakdown`
  const { data, error, mutate } = useSWR<Breakdown>(key, (k: string) => api.get<Breakdown>(k))
  const [busy, setBusy] = React.useState(false)
  const [note, setNote] = React.useState<string | null>(null)
  const [widths, setWidths] = React.useState<Record<Resizable, number>>(savedWidths)
  const resize = (col: Resizable) => (w: number, done: boolean) => {
    setWidths((cur) => {
      const next = { ...cur, [col]: w < 0 ? WIDTHS[col] : w }
      if (done) {
        try {
          window.localStorage.setItem(WIDTHS_KEY, JSON.stringify(next))
        } catch {
          /* private mode: still resized for now */
        }
      }
      return next
    })
  }
  const colStyle = (col: Resizable) => ({ width: widths[col], minWidth: widths[col], maxWidth: widths[col] })

  const addScene = async (after: string | null) => {
    try {
      await api.post(`${key}/scenes`, { after })
      await mutate()
    } catch (err) {
      setNote(err instanceof ApiError ? err.detail : "Couldn't add a scene")
    }
  }
  const removeScene = async (r: Row) => {
    try {
      await api.delete(`${key}/scenes/${encodeURIComponent(r.key)}`)
      await mutate()
    } catch (err) {
      setNote(err instanceof ApiError ? err.detail : "Couldn't take that scene off")
    }
  }

  const save = async (r: Row, field: 'summary' | 'story_day' | 'notes' | 'number' | 'heading', value: string) => {
    if ((r.edit[field] ?? '') === value.trim()) return
    try {
      const res = await api.patch<{ edit: Row['edit'] }>(key, { key: r.key, [field]: value })
      void mutate((cur) => (cur ? { ...cur, rows: cur.rows.map((x) => (x.key === r.key ? { ...x, edit: res.edit } : x)) } : cur), { revalidate: false })
    } catch (err) {
      setNote(err instanceof ApiError ? err.detail : "Couldn't save that")
    }
  }

  const rows = data?.rows ?? []
  const total = rows.reduce((n, r) => n + r.eighths, 0)

  return (
    <div className="ff-dock-room absolute inset-0 overflow-y-auto bg-bg-primary">
      <div className="mx-auto max-w-[1500px] px-3 py-4 sm:px-6 sm:py-5">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Link href={`/projects/${projectId}/scripts/${sid}`} className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
            <ArrowLeft className="h-4 w-4" /> {data?.script ?? 'Script'}
          </Link>
          <div className="flex-1" />
          {canEdit && data?.ai && (
            <>
              {(['missing', 'rewrite'] as const).map((mode) => (
                <Button
                  key={mode}
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  title={mode === 'rewrite' ? "Claude writes its summaries again; ones you typed stay" : undefined}
                  onClick={async () => {
                    setBusy(true)
                    setNote(null)
                    try {
                      const res = await api.post<Breakdown>(`${key}/summaries`, { rewrite: mode === 'rewrite' })
                      const before = rows.filter((r) => r.edit.summary).length
                      const after = res.rows.filter((r) => r.edit.summary).length
                      await mutate(res, { revalidate: false })
                      if (mode === 'missing') setNote(after > before ? `Wrote ${after - before} summaries.` : 'Claude wrote none: every scene with text has one already, or the script has no scene text.')
                    } catch (err) {
                      setNote(err instanceof ApiError ? err.detail : "Couldn't write the summaries")
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}
                  {mode === 'missing' ? 'Write missing summaries' : 'Rewrite summaries'}
                </Button>
              ))}
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-lg font-semibold text-text-primary">Scene list</h1>
          <div className="flex-1" />
          {canEdit && data && (
            <Button variant="secondary" size="sm" onClick={() => void addScene(rows.length ? rows[rows.length - 1].key : null)}>
              <Plus className="mr-1.5 h-3.5 w-3.5" /> Add scene
            </Button>
          )}
        </div>
        <p className="mt-0.5 max-w-3xl text-sm text-text-tertiary">
          {rows.length} scenes · {pages(total)} pages. Numbers, headings, summaries and story days here show in the
          continuity of every cut built from this script; a cut can still keep its own. Add a scene for a pickup or an
          insert the script doesn&apos;t have, then match it to its footage in Continuity.
        </p>
        {note && <p className="mt-3 text-sm text-status-error">{note}</p>}
        {error && <p className="mt-6 text-sm text-status-error">{error instanceof ApiError ? error.detail : "Couldn't read the script"}</p>}
        {!data && !error && <p className="mt-6 text-sm text-text-tertiary">Reading the script…</p>}
        {data && rows.length === 0 && <p className="mt-6 text-sm text-text-tertiary">No scene headings (INT. / EXT.) in this script yet.</p>}
        {rows.length > 0 && (
          <div className="mt-4 overflow-x-auto rounded-lg border border-border">
            <table className="w-max table-fixed text-sm">
              <thead className="bg-bg-secondary text-left text-[11px] uppercase tracking-wide text-text-tertiary">
                <tr>
                  <th className="w-20 px-2 py-2">#</th>
                  <th className="relative px-2 py-2" style={colStyle('scene')}>
                    Scene
                    <ColumnGrip width={widths.scene} onWidth={resize('scene')} label="scene" />
                  </th>
                  <th className="w-14 px-2 py-2">D/N</th>
                  <th className="w-12 px-2 py-2">Pg</th>
                  <th className="w-16 px-2 py-2">Length</th>
                  <th className="w-40 px-2 py-2">Characters</th>
                  <th className="relative px-2 py-2" style={colStyle('summary')}>
                    Summary
                    <ColumnGrip width={widths.summary} onWidth={resize('summary')} label="summary" />
                  </th>
                  <th className="w-24 px-2 py-2">Story day</th>
                  <th className="relative px-2 py-2" style={colStyle('notes')}>
                    Notes
                    <ColumnGrip width={widths.notes} onWidth={resize('notes')} label="notes" />
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-t border-border align-top hover:bg-white/[0.03]">
                    <td className="w-20 px-1 py-1">
                      <input
                        defaultValue={r.edit.number ?? r.number}
                        readOnly={!canEdit}
                        placeholder="No."
                        aria-label={`Number of scene ${r.edit.heading ?? r.heading}`}
                        title={r.edit.number !== undefined && r.number ? `The script says ${r.number}` : undefined}
                        onBlur={(e) => void save(r, 'number', e.target.value.trim() === r.number ? '' : e.target.value)}
                        className="w-full rounded bg-transparent px-1.5 py-1 font-mono text-xs text-text-secondary hover:bg-bg-tertiary focus:bg-bg-tertiary focus:outline-none"
                      />
                    </td>
                    <td className="px-1 py-1">
                      <div className="flex items-start gap-1">
                        <input
                          defaultValue={r.edit.heading ?? r.heading}
                          readOnly={!canEdit}
                          placeholder="Scene heading"
                          aria-label={`Heading of scene ${r.edit.number ?? r.number}`}
                          title={r.edit.heading !== undefined && r.heading ? `The script says ${r.heading}` : undefined}
                          onBlur={(e) => void save(r, 'heading', e.target.value.trim() === r.heading ? '' : e.target.value)}
                          className="min-w-0 flex-1 rounded bg-transparent px-1.5 py-1 text-sm text-text-primary hover:bg-bg-tertiary focus:bg-bg-tertiary focus:outline-none"
                        />
                        {r.added && <span className="mt-1.5 shrink-0 rounded bg-accent-muted px-1.5 py-px text-[10px] text-accent">added</span>}
                        {canEdit && (
                          <span className="mt-0.5 flex shrink-0 gap-0.5">
                            <button type="button" title="Add a scene after this one" onClick={() => void addScene(r.key)}
                              className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary">
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                            {r.added && (
                              <button type="button" title="Take this added scene off the list" onClick={() => void removeScene(r)}
                                className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-status-error">
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </span>
                        )}
                      </div>
                      {r.action && <span className="mt-0.5 block truncate px-1.5 text-[11px] text-text-tertiary" title={r.action}>{r.action}</span>}
                    </td>
                    <td className="px-2 py-2 text-xs text-text-secondary">{r.dn}</td>
                    <td className="px-2 py-2 text-xs text-text-secondary">{r.page ?? ''}</td>
                    <td className="px-2 py-2 text-xs text-text-secondary">{pages(r.eighths)}</td>
                    <td className="break-words px-2 py-2 text-xs text-text-secondary">{r.characters.join(', ')}</td>
                    {(['summary', 'story_day', 'notes'] as const).map((f) => (
                      <td key={f} className="px-1 py-1">
                        <textarea
                          defaultValue={r.edit[f] ?? ''}
                          readOnly={!canEdit}
                          rows={f === 'story_day' ? 1 : 2}
                          aria-label={`${f.replace('_', ' ')} of scene ${r.number || r.heading}`}
                          onBlur={(e) => void save(r, f, e.target.value)}
                          className="w-full resize-y rounded bg-transparent px-1.5 py-1 text-sm text-text-primary hover:bg-bg-tertiary focus:bg-bg-tertiary focus:outline-none"
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
