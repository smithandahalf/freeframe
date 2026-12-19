'use client'

/**
 * A tracker link (fork): a project's VFX list, music cue sheet and titles in
 * tabs, for people outside the project. Anyone with the link reads; with a
 * name and the edit password they can edit (every change is logged for the
 * project). Older cuts can be opened when the link allows it.
 */
import * as React from 'react'
import { Download, History, Loader2, Lock, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { ShotPreview } from '@/components/editorial/shot-preview'
import { ContinuitySummary, ContinuityTable, type Doc as ContinuityDoc, type Row as ContinuityRow } from '@/components/editorial/continuity-table'
import { ExportMenu } from '@/components/editorial/export-menu'
import { exportLink } from '@/lib/tracker-export'
import { PresenceBar } from '@/components/shared/presence-bar'
import { useCollab, type CollabKind } from '@/lib/collab'
import { duration, frameToSeconds, LICENCES, timecode, USAGES } from '@/lib/cue-sheet'
import { VFX_STATUSES, shotFrames, statusStyle, type VfxList, type VfxShot } from '@/lib/vfx'
import type { CueSheet, Cue } from '@/lib/cue-sheet'
import { defaultLook, linkTitleFonts, randomLook, type Look, type TitlesState, type TitleSection } from '@/lib/titles'
import { CardPreview, LookEditor } from '@/components/titles/title-design'
import { LinkError, linkFetch, setLinkSession } from '@/lib/tracker-links'
import { API_URL } from '@/lib/auth-transport'
import { cn } from '@/lib/utils'
import { LinkChangesTab, LinkCutListTab, LinkTranscriptTab } from '@/components/editorial/link-picture-tabs'
import { REASON_LABEL as ADR_REASON, STATUS_LABEL as ADR_STATUS, type AdrLine } from '@/lib/adr'

/** Bumped when someone saves a change on this link's trackers (live). */
const LiveTick = React.createContext(0)


type Info = {
  title: string
  project_name: string
  tabs: ('vfx' | 'music' | 'titles' | 'continuity' | 'adr' | 'changes' | 'cutlist' | 'transcript')[]
  requires_password: boolean
  edit_enabled: boolean
  allow_history: boolean
  allow_previews?: boolean
  allow_cut?: boolean
  allow_design?: boolean
  cut: { asset_id: string; name: string } | null
  me: { name: string; can_edit: boolean } | null
  /** The tabs editors may change (fork); older servers send none: all. */
  edit_tabs?: ('vfx' | 'music' | 'titles' | 'adr')[]
}
type Cut = { id: string; asset_name: string; file_name: string; created_at: string | null }

const TAB_LABEL = { vfx: 'VFX', music: 'Music', titles: 'Titles & credits', continuity: 'Continuity', adr: 'ADR', changes: 'Picture changes', cutlist: 'Cut list', transcript: 'Transcript' } as const
const cell = 'w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-sm text-text-primary outline-none hover:border-border focus:border-accent focus:bg-bg-secondary'

export default function TrackerLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = React.use(params)
  const [info, setInfo] = React.useState<Info | null>(null)
  const [fatal, setFatal] = React.useState<string | null>(null)
  const [tab, setTab] = React.useState<Info['tabs'][number] | null>(null)
  const [joinOpen, setJoinOpen] = React.useState<'view' | 'edit' | null>(null)
  const [cuts, setCuts] = React.useState<Cut[]>([])
  const [cut, setCut] = React.useState<string | null>(null)
  const [reload, setReload] = React.useState(0)
  // Live: who else is on this tab (members and guests), and fetch again when
  // anyone saves a change.
  const [live, setLive] = React.useState(0)
  const { people } = useCollab({
    kind: (tab ?? 'vfx') as CollabKind,
    guest: token,
    // Read-only views (fork) have no one editing to show.
    enabled: !!info && !!tab && tab !== 'changes' && tab !== 'cutlist' && tab !== 'transcript' && !cut && !info.requires_password,
    onChanged: () => setLive((n) => n + 1),
  })

  React.useEffect(() => {
    let alive = true
    linkFetch<Info>(token, '')
      .then((i) => {
        if (!alive) return
        setInfo(i)
        setTab((t) => t ?? i.tabs[0] ?? null)
        if (i.requires_password) setJoinOpen('view')
        if (i.allow_history && !i.requires_password) {
          void linkFetch<Cut[]>(token, '/cuts').then((c) => alive && setCuts(c)).catch(() => {})
        }
      })
      .catch((e) => alive && setFatal(e instanceof LinkError ? e.message : "Couldn't open this link"))
    return () => {
      alive = false
    }
  }, [token, reload])

  if (fatal) return <Center>{fatal}</Center>
  if (!info) return <Center><Loader2 className="h-5 w-5 animate-spin" /></Center>
  const canEdit = !!info.me?.can_edit && !cut
  // Editing only where the link allows it (fork): other tabs are view only.
  const editable = (t: 'vfx' | 'music' | 'titles' | 'adr') => !info.edit_tabs || info.edit_tabs.includes(t)
  const locked = info.requires_password

  return (
    <LiveTick.Provider value={live}>
    <div className="min-h-dvh bg-bg-primary text-text-primary">
      <header className="sticky top-0 z-10 border-b border-border bg-bg-primary/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs text-text-tertiary">{info.project_name}</p>
            <h1 className="truncate text-base font-semibold">{info.title || 'Trackers'}</h1>
          </div>
          {info.cut && <span className="hidden text-xs text-text-tertiary sm:inline">Cut: {info.cut.name}</span>}
          {info.allow_history && cuts.length > 1 && (tab === 'vfx' || tab === 'music') && (
            <label className="flex items-center gap-1.5 text-xs text-text-secondary">
              <History className="h-3.5 w-3.5" />
              <select
                value={cut ?? ''}
                onChange={(e) => setCut(e.target.value || null)}
                className="max-w-[14rem] rounded-md border border-border bg-bg-tertiary px-1.5 py-1 text-xs text-text-primary"
              >
                <option value="">Current cut</option>
                {cuts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.asset_name || c.file_name}
                    {c.created_at ? ` · ${new Date(c.created_at).toLocaleDateString()}` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <PresenceBar people={people} />
          {info.me ? (
            <span className="text-xs text-text-secondary">
              {info.me.name}
              {info.me.can_edit ? <span className="ml-1 text-accent">· editing</span> : ''}
            </span>
          ) : null}
          {info.edit_enabled && !info.me?.can_edit && !locked && (
            <button
              type="button"
              onClick={() => setJoinOpen('edit')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-text-inverse"
            >
              <Pencil className="h-3.5 w-3.5" /> Ask to edit
            </button>
          )}
        </div>
        {!locked && info.tabs.length > 1 && (
          <div className="mx-auto flex max-w-[1500px] gap-1 px-4 pb-2">
            {info.tabs.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={cn('rounded-full px-3.5 py-1.5 text-sm', tab === t ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover')}
              >
                {TAB_LABEL[t]}
              </button>
            ))}
          </div>
        )}
      </header>

      <main className="mx-auto max-w-[1500px] px-4 py-5">
        {locked ? (
          <div className="mx-auto mt-16 max-w-sm text-center text-sm text-text-tertiary">
            <Lock className="mx-auto mb-3 h-6 w-6" /> This link has a password.
            <button type="button" onClick={() => setJoinOpen('view')} className="mt-3 block w-full text-accent hover:underline">Enter it</button>
          </div>
        ) : tab === 'vfx' ? (
          <VfxTab key={`v${cut}${reload}`} token={token} cut={cut} canEdit={canEdit && editable('vfx')} previews={!!info.allow_previews} />
        ) : tab === 'music' ? (
          <MusicTab key={`m${cut}${reload}`} token={token} cut={cut} canEdit={canEdit && editable('music')} playable={!!info.allow_cut && !cut} />
        ) : tab === 'titles' ? (
          <TitlesTab key={`t${reload}`} token={token} canEdit={!!info.me?.can_edit && editable('titles')} design={!!info.allow_design} joined={!!info.me} />
        ) : tab === 'continuity' ? (
          <ContinuityTab key={`c${reload}`} token={token} playable={!!info.allow_cut} />
        ) : tab === 'adr' ? (
          <AdrTab key={`a${reload}`} token={token} playable={!!info.allow_cut} canEdit={canEdit && editable('adr')} />
        ) : tab === 'changes' ? (
          <LinkChangesTab key={`p${reload}`} token={token} />
        ) : tab === 'cutlist' ? (
          <LinkCutListTab key={`l${reload}`} token={token} />
        ) : tab === 'transcript' ? (
          <LinkTranscriptTab key={`x${reload}`} token={token} />
        ) : null}
        {cut && <p className="mt-3 text-xs text-amber-300">An older cut: read only.</p>}
      </main>

      {joinOpen && (
        <JoinDialog
          token={token}
          mode={joinOpen}
          needsPassword={info.requires_password}
          defaultName={info.me?.name ?? ''}
          onClose={() => setJoinOpen(null)}
          onJoined={() => {
            setJoinOpen(null)
            setReload((n) => n + 1)
          }}
        />
      )}
    </div>
    </LiveTick.Provider>
  )
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh items-center justify-center bg-bg-primary p-6 text-sm text-text-secondary">{children}</div>
}

function JoinDialog({
  token, mode, needsPassword, defaultName, onClose, onJoined,
}: {
  token: string; mode: 'view' | 'edit'; needsPassword: boolean; defaultName: string; onClose: () => void; onJoined: () => void
}) {
  const [name, setName] = React.useState(defaultName)
  const [password, setPassword] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const downOnBackdrop = React.useRef(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await linkFetch<{ session: string | null }>(token, '/join', {
        method: 'POST',
        body: mode === 'edit' ? { name, edit_password: password } : { name, password },
      })
      if (res.session) setLinkSession(token, res.session)
      onJoined()
    } catch (err) {
      setError(err instanceof LinkError ? err.message : "Couldn't join")
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      // Close on a click that starts and ends on the backdrop, not when a
      // text selection started in a field ends out here.
      onMouseDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (downOnBackdrop.current && e.target === e.currentTarget) onClose()
        downOnBackdrop.current = false
      }}
    >
      <form onSubmit={submit} className="w-full max-w-sm animate-scale-in space-y-3 rounded-2xl border border-white/10 bg-[#141418] p-5 shadow-2xl">
        <h2 className="text-base font-semibold">{mode === 'edit' ? 'Edit these lists' : 'Open this link'}</h2>
        <p className="text-sm text-text-tertiary">
          {mode === 'edit'
            ? 'Your name goes with every change you make. Ask whoever sent you the link for the edit password.'
            : needsPassword
              ? 'Enter your name and the password you were given.'
              : 'Enter your name.'}
        </p>
        <input autoFocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name"
          className="h-9 w-full rounded-lg border border-border bg-bg-secondary px-3 text-sm outline-none focus:border-accent" />
        <input type="password" required={mode === 'edit' || needsPassword} value={password} onChange={(e) => setPassword(e.target.value)}
          placeholder={mode === 'edit' ? 'Edit password' : 'Password'}
          className="h-9 w-full rounded-lg border border-border bg-bg-secondary px-3 text-sm outline-none focus:border-accent" />
        {error && <p className="text-sm text-status-error">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-text-secondary hover:bg-white/5">Cancel</button>
          <button type="submit" disabled={busy || !name.trim()} className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-text-inverse disabled:opacity-50">
            {busy ? 'Checking…' : mode === 'edit' ? 'Start editing' : 'Open'}
          </button>
        </div>
      </form>
    </div>
  )
}

function useLinkData<T>(token: string, path: string) {
  const [data, setData] = React.useState<T | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  // Someone saved a change (live trackers): fetch again in place.
  const live = React.useContext(LiveTick)
  React.useEffect(() => {
    let alive = true
    linkFetch<T>(token, path)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(e instanceof LinkError ? e.message : "Couldn't load"))
    return () => {
      alive = false
    }
  }, [token, path, live])
  return { data, setData, error }
}

function csv(rows: string[][], name: string) {
  const text = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    a.remove()
    URL.revokeObjectURL(url)
  }, 0)
}

function Field({ value, disabled = false, onSave, list, placeholder }: { value: string; disabled?: boolean; onSave: (v: string) => void; list?: string; placeholder?: string }) {
  const [draft, setDraft] = React.useState(value)
  const [seen, setSeen] = React.useState(value)
  if (value !== seen) {
    setSeen(value)
    setDraft(value)
  }
  if (disabled) return <div className="px-2 py-1 text-sm">{value || <span className="text-text-tertiary">—</span>}</div>
  return (
    <input value={draft} list={list} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft.trim() !== value && onSave(draft.trim())}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} className={cell} />
  )
}

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <table className="w-full min-w-[900px] border-collapse text-sm">
        <thead>
          <tr className="bg-bg-secondary text-left text-[11px] uppercase tracking-wider text-text-tertiary">
            {head.map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

function VfxTab({ token, cut, canEdit, previews }: { token: string; cut: string | null; canEdit: boolean; previews: boolean }) {
  const { data, setData, error } = useLinkData<VfxList>(token, cut ? `/cuts/${cut}/vfx` : '/vfx')
  const [saveError, setSaveError] = React.useState<string | null>(null)
  const [playing, setPlaying] = React.useState<number | null>(null)
  if (error) return <p className="text-sm text-status-error">{error}</p>
  if (!data) return <Loader2 className="h-5 w-5 animate-spin text-text-tertiary" />
  if (!data.import) return <p className="text-sm text-text-tertiary">No VFX list yet.</p>
  const fps = data.import.fps || 24
  const columns = data.columns ?? []
  const save = async (s: VfxShot, change: Record<string, unknown>) => {
    setSaveError(null)
    setData((cur) => cur && { ...cur, shots: cur.shots.map((x) => (x.shot_id === s.shot_id ? { ...x, ...change } : x)) })
    try {
      await linkFetch(token, `/vfx/${encodeURIComponent(s.shot_id)}`, { method: 'PATCH', body: change })
    } catch (e) {
      setSaveError(e instanceof LinkError ? e.message : "Couldn't save")
    }
  }
  const showNotes = data.shots.some((s) => s.notes) || canEdit
  return (
    <>
      <div className="mb-3 flex items-center gap-3">
        <p className="flex-1 text-sm text-text-tertiary">
          {data.shots.length} shots · {data.handles ?? 8}-frame handles
          {previews && !cut && data.previews?.confirmed && (data.previews.status === 'queued' || data.previews.status === 'rendering') &&
            ` · getting shots ready to play (${data.previews.done} of ${data.previews.total || '…'})`}
        </p>
        <button type="button" onClick={() => csv([
          ['Shot', 'Reel', 'In', 'Out', 'Cut frames', 'Total with handles', 'Status', 'Vendor', 'Due', 'Description', ...(showNotes ? ['Notes'] : []), ...columns.map((c) => c.label)],
          ...data.shots.map((s) => {
            const fr = shotFrames(s, data.handles)
            return [s.shot_id, String(s.reel), timecode(s.record_in, fps), timecode(s.record_out, fps), String(fr.cut), String(fr.total),
              statusStyle(s.status).label, s.vendor, s.due_date, s.description, ...(showNotes ? [s.notes] : []), ...columns.map((c) => s.extra?.[c.key] ?? '')]
          }),
        ], 'VFX.csv')} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
          <Download className="h-3 w-3" /> CSV
        </button>
        {!cut && <ExportMenu compact run={(format, thumbs) => exportLink(token, 'vfx', format, thumbs)} />}
      </div>
      {saveError && <p className="mb-2 text-sm text-status-error">{saveError}</p>}
      <Table head={['', 'Shot', 'In', 'Frames', 'Status', 'Vendor', 'Due', 'Description', ...(showNotes ? ['Notes'] : []), ...columns.map((c) => c.label)]}>
        {data.shots.map((s) => {
          const fr = shotFrames(s, data.handles)
          const st = statusStyle(s.status)
          return (
            <tr key={s.key} data-collab-row={s.key} className="border-t border-border align-top">
              <td className="w-[132px] px-3 py-2">
                <button
                  type="button"
                  disabled={!previews}
                  onClick={() => setPlaying(data.shots.indexOf(s))}
                  className="group relative block disabled:cursor-default"
                  title={previews ? 'Play this shot' : undefined}
                >
                  <LinkStill
                    token={token}
                    cut={cut}
                    seconds={s.still_t ?? Math.min(frameToSeconds(s.record_out, data.import!), frameToSeconds(s.record_in, data.import!) + 0.5) + (data.import!.frame_offset ?? 0) / fps}
                  />
                  {previews && (
                    <span className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100">
                      <span className="rounded-full bg-black/60 p-1.5"><Play className="h-4 w-4 text-white" /></span>
                    </span>
                  )}
                </button>
              </td>
              <td className="px-3 py-2"><div className="font-mono text-[13px]">{s.shot_id}</div><div className="text-[11px] text-text-tertiary">Reel {s.reel}</div></td>
              <td className="px-3 py-2 font-mono text-xs text-text-secondary">{timecode(s.record_in, fps)}</td>
              <td className="px-3 py-2 font-mono text-xs"><div>{fr.total} <span className="text-text-tertiary">total</span></div><div className="text-[11px] text-text-tertiary">{fr.cut} + {fr.handles} ×2</div></td>
              <td className="px-1 py-1.5" data-collab-col="status">
                {canEdit ? (
                  <select value={s.status} onChange={(e) => save(s, { status: e.target.value })} className={cn('rounded-full border-0 px-2.5 py-1 text-xs outline-none', st.className)}>
                    {VFX_STATUSES.map((o) => <option key={o.value || 'none'} value={o.value} className="bg-bg-secondary text-text-primary">{o.label}</option>)}
                  </select>
                ) : <span className={cn('rounded-full px-2.5 py-1 text-xs', st.className)}>{st.label}</span>}
              </td>
              <td className="px-1 py-1" data-collab-col="vendor"><Field value={s.vendor} disabled={!canEdit} onSave={(v) => save(s, { vendor: v })} /></td>
              <td className="px-1 py-1" data-collab-col="due">
                {canEdit ? <input type="date" value={s.due_date} onChange={(e) => save(s, { due_date: e.target.value })} className={cn(cell, '[color-scheme:dark]')} /> : <div className="px-2 py-1">{s.due_date || '—'}</div>}
              </td>
              <td className="px-1 py-1" data-collab-col="description"><Field value={s.description} disabled={!canEdit} onSave={(v) => save(s, { description: v })} /></td>
              {showNotes && <td className="px-1 py-1" data-collab-col="notes"><Field value={s.notes} disabled={!canEdit} onSave={(v) => save(s, { notes: v })} /></td>}
              {columns.map((c) => (
                <td key={c.key} className="px-1 py-1" data-collab-col={`x_${c.key}`}><Field value={s.extra?.[c.key] ?? ''} disabled={!canEdit} onSave={(v) => save(s, { extra: { [c.key]: v } })} /></td>
              ))}
            </tr>
          )
        })}
      </Table>
      {playing !== null && data.shots[playing] && (
        <LinkShotPreview
          token={token}
          cut={cut}
          shot={data.shots[playing]}
          onPrev={playing > 0 ? () => setPlaying(playing - 1) : undefined}
          onNext={playing < data.shots.length - 1 ? () => setPlaying(playing + 1) : undefined}
          onClose={() => setPlaying(null)}
        />
      )}
    </>
  )
}

/** A shot played from its own short clip (the link never gets the cut). */
function LinkShotPreview({
  token, cut, shot, onPrev, onNext, onClose,
}: {
  token: string; cut: string | null; shot: VfxShot; onPrev?: () => void; onNext?: () => void; onClose: () => void
}) {
  type Clip = { url: string; clip_start: number; start_t: number; end_t: number; fps: number; handles: number; record_in: number; record_out: number }
  const [clip, setClip] = React.useState<Clip | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  React.useEffect(() => {
    let alive = true
    linkFetch<Clip>(token, `/clip?record_in=${shot.record_in}${cut ? `&cut=${cut}` : ''}`)
      .then((c) => alive && setClip(c))
      .catch((e) => alive && setError(e instanceof LinkError ? e.message : "Couldn't make a clip of that shot"))
    return () => {
      alive = false
    }
  }, [token, cut, shot.record_in])
  if (!clip) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70" onClick={onClose}>
        <div className="rounded-xl bg-[#141418] px-5 py-4 text-sm text-text-secondary">
          {error ?? (<span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Making a clip of {shot.shot_id}…</span>)}
        </div>
      </div>
    )
  }
  return (
    <ShotPreview
      assetId=""
      versionId={undefined}
      src={clip.url}
      fps={clip.fps}
      handles={clip.handles}
      recordIn={clip.record_in}
      shot={{
        key: `${shot.key}`,
        title: shot.shot_id,
        subtitle: shot.description || undefined,
        start: clip.start_t - clip.clip_start,
        end: clip.end_t - clip.clip_start,
        frames: clip.record_out - clip.record_in,
      }}
      onPrev={onPrev}
      onNext={onNext}
      onClose={onClose}
    />
  )
}

/** A still of the cut for a VFX row, loaded when it scrolls into view. */
function LinkStill({ token, cut, seconds, fill = false }: { token: string; cut: string | null; seconds: number; fill?: boolean }) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [url, setUrl] = React.useState<string | null>(null)
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    let alive = true
    const load = () =>
      linkFetch<{ url: string }>(token, `/frame?t=${seconds.toFixed(1)}${cut ? `&cut=${cut}` : ''}`)
        .then((r) => alive && setUrl(r.url))
        .catch(() => {})
    if (typeof IntersectionObserver === 'undefined') {
      void load()
      return () => {
        alive = false
      }
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect()
        void load()
      }
    }, { rootMargin: '200px' })
    io.observe(el)
    return () => {
      alive = false
      io.disconnect()
    }
  }, [token, cut, seconds])
  return (
    <div ref={ref} className={fill ? 'relative h-full w-full overflow-hidden bg-black/40' : 'relative aspect-video w-[108px] overflow-hidden rounded-md bg-black/40'}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url && <img src={url} alt="" className="absolute inset-0 h-full w-full object-cover" loading="lazy" />}
    </div>
  )
}

function MusicTab({ token, cut, canEdit, playable }: { token: string; cut: string | null; canEdit: boolean; playable: boolean }) {
  const { data, setData, error } = useLinkData<CueSheet>(token, cut ? `/cuts/${cut}/cues` : '/cues')
  const [saveError, setSaveError] = React.useState<string | null>(null)
  const [playing, setPlaying] = React.useState<Cue | null>(null)
  const [picked, setPicked] = React.useState<string | null>(null)
  const [stream, setStream] = React.useState<string | null>(null)
  const [streamError, setStreamError] = React.useState<string | null>(null)
  const list = data?.cues ?? []
  const play = async (c: Cue) => {
    setStreamError(null)
    if (!stream) {
      try {
        const r = await linkFetch<{ url: string }>(token, '/cut-stream')
        setStream(r.url.startsWith('/') ? `${API_URL}${r.url}` : r.url)
      } catch (e) {
        setStreamError(e instanceof LinkError ? e.message : "Couldn't play the cut")
        return
      }
    }
    setPlaying(c)
  }
  // Like the VFX tracker: click a row to pick it, Space looks at it, ↑/↓ move.
  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (playing || e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable || t.closest('[role="dialog"], [role="menu"]')) return
      const i = list.findIndex((c) => c.id === picked)
      if (i < 0) return
      if (e.key === ' ' && playable) {
        e.preventDefault()
        void play(list[i])
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const j = Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))
        setPicked(list[j].id)
        document.querySelector(`[data-link-cue="${j}"]`)?.scrollIntoView({ block: 'nearest' })
      } else if (e.key === 'Escape') setPicked(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })
  if (error) return <p className="text-sm text-status-error">{error}</p>
  if (!data) return <Loader2 className="h-5 w-5 animate-spin text-text-tertiary" />
  if (!data.import) return <p className="text-sm text-text-tertiary">No cue sheet yet.</p>
  const fps = data.import.fps || 24
  const cues = data.cues
  const private_ = canEdit || cues.some((c) => c.notes || c.license_status)
  const save = async (c: Cue, change: Record<string, string>) => {
    setSaveError(null)
    try {
      const res = await linkFetch<{ cues: Cue[] }>(token, `/cues/${c.id}`, { method: 'PATCH', body: change })
      setData((cur) => cur && { ...cur, cues: res.cues })
    } catch (e) {
      setSaveError(e instanceof LinkError ? e.message : "Couldn't save")
    }
  }
  return (
    <>
      <div className="mb-3 flex items-center gap-3">
        <p className="flex-1 text-sm text-text-tertiary">{cues.length} cues · {data.import.sequence_name}</p>
        <button type="button" onClick={() => csv([
          ['Cue', 'Reel', 'Title', 'Composer', 'Publisher', 'PRO', 'Usage', 'Scene', 'In', 'Out', 'Duration', ...(private_ ? ['Licence', 'Notes'] : [])],
          ...cues.map((c) => [c.cue_number, String(c.reel), c.title, c.composer, c.publisher, c.pro, c.usage, c.scene || c.scene_hint || '', timecode(c.record_in, fps), timecode(c.record_out, fps), duration(c.record_out - c.record_in, fps), ...(private_ ? [c.license_status, c.notes] : [])]),
        ], 'Cue sheet.csv')} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
          <Download className="h-3 w-3" /> CSV
        </button>
        {!cut && <ExportMenu compact run={(format, thumbs) => exportLink(token, 'music', format, thumbs)} />}
      </div>
      {saveError && <p className="mb-2 text-sm text-status-error">{saveError}</p>}
      {streamError && <p className="mb-2 text-sm text-status-error">{streamError}</p>}
      {playing && stream && (
        <ShotPreview
          assetId=""
          versionId={undefined}
          src={stream}
          fps={fps}
          pad={5}
          recordIn={playing.record_in}
          offset={playing.start_t !== undefined ? 0 : data.import.frame_offset ?? 0}
          simple
          note="Cue · 5 s either side"
          shot={{
            key: playing.id,
            title: `${playing.cue_number} ${playing.title || playing.source_name}`,
            subtitle: [playing.composer, `${timecode(playing.record_in, fps)} · ${duration(playing.record_out - playing.record_in, fps)}`].filter(Boolean).join(' · '),
            start: playing.start_t ?? frameToSeconds(playing.record_in, data.import) + 0.5 / fps,
            end: playing.end_t ?? frameToSeconds(playing.record_out, data.import),
            frames: playing.record_out - playing.record_in,
          }}
          onPrev={() => { const i = cues.findIndex((x) => x.id === playing.id); if (i > 0) setPlaying(cues[i - 1]) }}
          onNext={() => { const i = cues.findIndex((x) => x.id === playing.id); if (i >= 0 && i < cues.length - 1) setPlaying(cues[i + 1]) }}
          onClose={() => setPlaying(null)}
        />
      )}
      <Table head={['', 'Cue', 'Title', 'Composer', 'Publisher', 'PRO', 'Usage', 'Scene', 'In', 'Dur.', ...(private_ ? ['Licence', 'Notes'] : [])]}>
        {cues.map((c, i) => (
          <tr
            key={c.id}
            data-collab-row={c.id}
            data-link-cue={i}
            onClick={(e) => {
              const t = e.target as HTMLElement
              if (t.closest('button, a')) return
              if (!t.closest('input, textarea, select')) (document.activeElement as HTMLElement | null)?.blur?.()
              setPicked(c.id)
            }}
            onDoubleClick={(e) => {
              const t = e.target as HTMLElement
              if (playable && !t.closest('input, textarea, select, button, a')) void play(c)
            }}
            className={cn('border-t border-border align-top hover:bg-white/[0.04]', picked === c.id && 'bg-white/[0.06] hover:bg-white/[0.06]')}
          >
            <td className="w-[8rem] px-2 py-1.5">
              {c.still_t !== undefined ? (
                <button
                  type="button"
                  disabled={!playable}
                  onClick={() => { setPicked(c.id); void play(c) }}
                  title={playable ? 'Play in the cut (or pick the row and press Space)' : undefined}
                  aria-label={`Play cue ${c.cue_number} in the cut`}
                  className="group relative block aspect-video w-[7.5rem] overflow-hidden rounded-md bg-black/40"
                >
                  <LinkStill token={token} cut={null} seconds={c.still_t} fill />
                  {playable && (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/40">
                      <Play className="h-4 w-4 text-white opacity-0 drop-shadow group-hover:opacity-100" />
                    </span>
                  )}
                </button>
              ) : null}
            </td>
            <td className="px-3 py-2 font-mono text-xs text-text-secondary">{c.cue_number}</td>
            <td className="px-1 py-1" data-collab-col="title"><Field value={c.title} disabled={!canEdit} onSave={(v) => save(c, { title: v })} /><div className="truncate px-2 text-[11px] text-text-tertiary">{c.source_name}</div></td>
            <td className="px-1 py-1" data-collab-col="composer"><Field value={c.composer} disabled={!canEdit} onSave={(v) => save(c, { composer: v })} /></td>
            <td className="px-1 py-1" data-collab-col="publisher"><Field value={c.publisher} disabled={!canEdit} onSave={(v) => save(c, { publisher: v })} /></td>
            <td className="px-1 py-1" data-collab-col="pro"><Field value={c.pro} disabled={!canEdit} onSave={(v) => save(c, { pro: v })} /></td>
            <td className="px-1 py-1">
              {canEdit ? (
                <select value={c.usage} onChange={(e) => save(c, { usage: e.target.value })} className={cell}>
                  {USAGES.map(([v, l]) => <option key={v} value={v} title={l}>{v || l}</option>)}
                </select>
              ) : <div className="px-2 py-1">{c.usage || '—'}</div>}
            </td>
            <td className="min-w-[14rem] px-1 py-1" data-collab-col="scene">
              {canEdit ? (
                <Field value={c.scene ?? ''} placeholder={c.scene_hint || 'Scene description'} onSave={(v) => save(c, { scene: v })} />
              ) : <div className="px-2 py-1 text-sm">{c.scene || c.scene_hint || '—'}</div>}
            </td>
            <td className="px-3 py-2 font-mono text-xs text-text-secondary">{timecode(c.record_in, fps)}</td>
            <td className="px-3 py-2 font-mono text-xs text-text-secondary">{duration(c.record_out - c.record_in, fps)}</td>
            {private_ && (
              <>
                <td className="px-1 py-1">
                  {canEdit ? (
                    <select value={c.license_status} onChange={(e) => save(c, { license_status: e.target.value })} className={cell}>
                      {LICENCES.map((v) => <option key={v} value={v}>{v || '—'}</option>)}
                    </select>
                  ) : <div className="px-2 py-1">{c.license_status || '—'}</div>}
                </td>
                <td className="px-1 py-1"><Field value={c.notes} disabled={!canEdit} onSave={(v) => save(c, { notes: v })} /></td>
              </>
            )}
          </tr>
        ))}
      </Table>
    </>
  )
}

function TitlesTab({ token, canEdit, design, joined }: { token: string; canEdit: boolean; design: boolean; joined: boolean }) {
  const { data, setData, error } = useLinkData<TitlesState>(token, '/titles')
  const [saving, setSaving] = React.useState<string | null>(null)
  const [view, setView] = React.useState<'list' | 'design'>('list')
  if (error) return <p className="text-sm text-status-error">{error}</p>
  if (!data) return <Loader2 className="h-5 w-5 animate-spin text-text-tertiary" />
  const switcher = design && (
    <div className="mx-auto mb-3 flex max-w-5xl gap-1">
      {(['list', 'design'] as const).map((v) => (
        <button key={v} type="button" onClick={() => setView(v)}
          className={cn('rounded-full px-3 py-1 text-xs', view === v ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover')}>
          {v === 'list' ? 'Credits' : 'Designer'}
        </button>
      ))}
    </div>
  )
  if (design && view === 'design') {
    return (
      <>
        {switcher}
        <LinkDesigner token={token} state={data} canEdit={canEdit} joined={joined} onApplied={(doc, rev) => setData({ ...data, doc, rev })} />
      </>
    )
  }
  const save = async (sections: TitleSection[]) => {
    const doc = { ...data.doc, sections }
    setData({ ...data, doc })
    setSaving('Saving…')
    try {
      const res = await linkFetch<{ rev: number }>(token, '/titles', { method: 'PUT', body: { doc, rev: data.rev } })
      setData((cur) => cur && { ...cur, doc, rev: res.rev })
      setSaving('Saved')
    } catch (e) {
      setSaving(e instanceof LinkError ? e.message : 'Not saved')
    }
  }
  const sections = data.doc.sections
  const setItem = (si: number, ii: number, patch: { role?: string; names?: string[] }) =>
    save(sections.map((s, a) => (a !== si ? s : { ...s, items: s.items.map((it, b) => (b === ii ? { ...it, ...patch } : it)) })))
  return (
    <>
    {switcher}
    <div className="mx-auto max-w-3xl space-y-4">
      {saving && <p className="text-xs text-text-tertiary">{saving}</p>}
      {sections.map((s, si) => (
        <section key={s.id} className="rounded-xl border border-border">
          <h2 className="border-b border-border px-4 py-2 text-sm font-semibold">{s.name}</h2>
          <ul className="divide-y divide-border/60">
            {s.items.map((it, ii) => (
              <li key={it.id} className="grid grid-cols-[1fr_1.5fr_auto] items-start gap-2 px-2 py-1.5">
                <Field value={it.role} disabled={!canEdit} onSave={(v) => setItem(si, ii, { role: v })} />
                <Field value={it.names.join(', ')} disabled={!canEdit} onSave={(v) => setItem(si, ii, { names: v.split(',').map((x) => x.trim()).filter(Boolean) })} />
                {canEdit ? (
                  <button type="button" aria-label="Delete credit" onClick={() => save(sections.map((x, a) => (a !== si ? x : { ...x, items: x.items.filter((_, b) => b !== ii) })))} className="rounded p-1.5 text-text-tertiary hover:text-status-error">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : <span />}
              </li>
            ))}
          </ul>
          {canEdit && (
            <button type="button" onClick={() => save(sections.map((x, a) => (a !== si ? x : { ...x, items: [...x.items, { id: Math.random().toString(36).slice(2, 12), role: '', names: [] }] })))}
              className="flex w-full items-center gap-1.5 px-4 py-2 text-xs text-accent hover:bg-white/[0.03]">
              <Plus className="h-3.5 w-3.5" /> Add credit
            </button>
          )}
        </section>
      ))}
      {canEdit && <p className="text-xs text-text-tertiary">Several names in one credit: separate them with commas.</p>}
    </div>
    </>
  )
}

/** The title designer on a link (fork): try looks on the credits over black.
 *  Nothing here is live: send it to the team (a saved version they can
 *  restore), or, for people who may edit, apply it. */
function LinkDesigner({ token, state, canEdit, joined, onApplied }: {
  token: string
  state: TitlesState
  canEdit: boolean
  joined: boolean
  onApplied: (doc: TitlesState['doc'], rev: number) => void
}) {
  const [doc, setDoc] = React.useState(() => ({ ...state.doc, looks: state.doc.looks.length ? state.doc.looks : [defaultLook()] }))
  const [lookId, setLookId] = React.useState<string>(() => doc.looks[0].id)
  const firstItem = doc.sections.flatMap((s) => s.items.map((it) => ({ s, it })))[0]
  const [pick, setPick] = React.useState<string | null>(firstItem?.it.id ?? null)
  const [note, setNote] = React.useState('')
  const [msg, setMsg] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => {
    linkTitleFonts()
  }, [])
  const look = doc.looks.find((l) => l.id === lookId) ?? doc.looks[0]
  const all = doc.sections.flatMap((s) => s.items.map((it) => ({ s, it })))
  const shown = all.find((x) => x.it.id === pick) ?? all[0]
  const item = shown ? shown.it : { role: 'Directed by', names: ['Your Name'] }
  const setLook = (p: Partial<Look>) => setDoc((d) => ({ ...d, looks: d.looks.map((l) => (l.id === look.id ? { ...l, ...p } : l)) }))
  const addLook = (l: Look) => {
    setDoc((d) => ({ ...d, looks: [...d.looks, l] }))
    setLookId(l.id)
  }
  const giveLook = (sectionId: string) => setDoc((d) => ({ ...d, sections: d.sections.map((s) => (s.id === sectionId ? { ...s, look: look.id } : s)) }))
  const send = async () => {
    setBusy(true)
    setMsg(null)
    try {
      await linkFetch(token, '/titles/suggest', { method: 'POST', body: { doc, note } })
      setMsg('Sent: the team will find it in Titles › Versions.')
      setNote('')
    } catch (e) {
      setMsg(e instanceof LinkError ? e.message : "Couldn't send it")
    } finally {
      setBusy(false)
    }
  }
  const apply = async () => {
    if (!window.confirm('Make these the live titles for everyone?')) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await linkFetch<{ rev: number }>(token, '/titles', { method: 'PUT', body: { doc, rev: state.rev } })
      onApplied(doc, res.rev)
      setMsg('Applied.')
    } catch (e) {
      setMsg(e instanceof LinkError ? e.message : "Couldn't apply it (someone may have changed the titles: reload)")
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mx-auto grid max-w-5xl gap-4 lg:grid-cols-[1fr_20rem]">
      <div className="min-w-0">
        <div className="overflow-hidden rounded-xl border border-border">
          <CardPreview look={look} item={item} still={null} src={null} onLook={setLook} />
        </div>
        <p className="mt-2 text-[11px] text-text-tertiary">Over black. Pick a credit to see it; the look you edit on the right applies to the sections you give it.</p>
        <div className="mt-3 max-h-72 space-y-3 overflow-y-auto pr-1">
          {doc.sections.map((s) => (
            <div key={s.id}>
              <div className="mb-1 flex items-center gap-2">
                <span className="flex-1 text-[11px] font-medium uppercase tracking-wide text-text-tertiary">{s.name}</span>
                <span className="text-[11px] text-text-tertiary">{(doc.looks.find((l) => l.id === s.look) ?? doc.looks[0]).name}</span>
                <button type="button" onClick={() => giveLook(s.id)} disabled={s.look === look.id} className="text-[11px] text-accent enabled:hover:underline disabled:text-text-tertiary">
                  {s.look === look.id ? 'Uses this look' : 'Use this look'}
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {s.items.map((it) => (
                  <button key={it.id} type="button" onClick={() => setPick(it.id)}
                    className={cn('max-w-[14rem] truncate rounded-md px-2 py-1 text-left text-xs', pick === it.id ? 'bg-accent/20 text-text-primary' : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover')}>
                    {it.role ? `${it.role}: ` : ''}{it.names.join(', ')}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="rounded-xl border border-border bg-bg-secondary/40 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <select value={look.id} onChange={(e) => setLookId(e.target.value)} className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary">
            {doc.looks.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
          <button type="button" onClick={() => addLook({ ...look, id: Math.random().toString(36).slice(2, 12), name: `${look.name} copy` })} className="rounded-md bg-bg-tertiary px-2 py-1.5 text-xs text-text-secondary hover:bg-bg-hover">Copy</button>
          <button type="button" onClick={() => addLook(randomLook())} className="rounded-md bg-bg-tertiary px-2 py-1.5 text-xs text-text-secondary hover:bg-bg-hover">Shuffle</button>
          <button
            type="button"
            disabled={doc.looks.length < 2}
            onClick={() => {
              if (doc.looks.length < 2) return
              setDoc((d) => ({ ...d, looks: d.looks.filter((l) => l.id !== look.id) }))
              setLookId(doc.looks.find((l) => l.id !== look.id)!.id)
            }}
            className="rounded-md bg-bg-tertiary px-2 py-1.5 text-xs text-text-secondary hover:bg-bg-hover hover:text-status-error disabled:opacity-40"
          >
            Delete
          </button>
        </div>
        <LookEditor
          look={look}
          onChange={setLook}
          onUseForCrawl={() => setDoc((d) => ({ ...d, crawl: { ...d.crawl, look: look.id } }))}
          isCrawl={doc.crawl.look === look.id}
        />
        <div className="mt-4 space-y-2 border-t border-white/10 pt-3">
          {joined ? (
            <>
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="A note for the team (optional)" className="h-8 w-full rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary" />
              <button type="button" disabled={busy} onClick={() => void send()} className="w-full rounded-md bg-accent py-2 text-xs font-medium text-text-inverse disabled:opacity-50">
                Send to the team
              </button>
              {canEdit && (
                <button type="button" disabled={busy} onClick={() => void apply()} className="w-full rounded-md border border-border py-2 text-xs text-text-primary hover:bg-bg-hover disabled:opacity-50">
                  Make these the live titles
                </button>
              )}
            </>
          ) : (
            <p className="text-xs text-text-tertiary">Play freely: nothing you try here changes the titles. Add your name (top right) to send a version to the team.</p>
          )}
          {msg && <p className="text-xs text-text-secondary">{msg}</p>}
        </div>
      </div>
    </div>
  )
}


function ContinuityTab({ token, playable }: { token: string; playable: boolean }) {
  const { data: doc, error } = useLinkData<ContinuityDoc>(token, '/continuity')
  const [hideOmitted, setHideOmitted] = React.useState(false)
  const [look, setLook] = React.useState<ContinuityRow | null>(null)
  const [stream, setStream] = React.useState<string | null>(null)
  const [streamError, setStreamError] = React.useState<string | null>(null)
  const open = async (r: ContinuityRow) => {
    setStreamError(null)
    if (!stream) {
      try {
        const res = await linkFetch<{ url: string }>(token, '/cut-stream')
        setStream(res.url.startsWith('/') ? `${API_URL}${res.url}` : res.url)
      } catch (e) {
        setStreamError(e instanceof LinkError ? e.message : "Couldn't play the cut")
        return
      }
    }
    setLook(r)
  }
  if (error) return <p className="text-sm text-status-error">{error}</p>
  if (!doc) return <p className="text-sm text-text-tertiary">Loading…</p>
  if (!doc.rows?.length) return <p className="text-sm text-text-tertiary">No continuity yet.</p>
  return (
    <div className="flex flex-col">
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <div className="flex-1"><ContinuitySummary doc={doc} /></div>
        <label className="flex items-center gap-1.5 text-xs text-text-secondary">
          <input type="checkbox" className="accent-[var(--accent)]" checked={hideOmitted} onChange={(e) => setHideOmitted(e.target.checked)} />
          Hide omitted
        </label>
        <ExportMenu compact run={(format, thumbs) => exportLink(token, 'continuity', format, thumbs)} />
      </div>
      {streamError && <p className="mb-2 text-sm text-status-error">{streamError}</p>}
      <ContinuityTable
        doc={doc}
        canEdit={false}
        hideOmitted={hideOmitted}
        thumb={(t) => <LinkStill token={token} cut={null} seconds={t} fill />}
        onPlay={playable ? (r) => void open(r) : undefined}
      />
      {look && stream && look.start !== null && (
        <ShotPreview
          assetId=""
          versionId={undefined}
          src={stream}
          fps={doc.import?.fps || 24}
          pad={2}
          simple
          note="Scene · 2 s either side"
          shot={{ key: look.key, title: `${look.number ? `${look.number} ` : ''}${look.heading}`, subtitle: look.edit.summary ?? look.summary ?? undefined, start: look.start, end: look.end ?? look.start + 5 }}
          onClose={() => setLook(null)}
        />
      )}
    </div>
  )
}


/** The ADR list on a link (fork): read only, thumbnails, and the cut's
 *  stretch for each line when the link plays the cut. */
function AdrTab({ token, playable, canEdit = false }: { token: string; playable: boolean; canEdit?: boolean }) {
  const { data: loaded, error } = useLinkData<{ lines: AdrLine[] }>(token, '/adr')
  // Edits show at once (fork); the server's answer replaces the line.
  const [edited, setEdited] = React.useState<Record<string, AdrLine>>({})
  const [saveError, setSaveError] = React.useState<string | null>(null)
  const data = loaded && { ...loaded, lines: loaded.lines.map((l) => edited[l.id] ?? l) }
  const saveLine = async (x: AdrLine, change: Partial<AdrLine>) => {
    setSaveError(null)
    setEdited((e) => ({ ...e, [x.id]: { ...x, ...change } }))
    try {
      const res = await linkFetch<AdrLine>(token, `/adr/${x.id}`, { method: 'PATCH', body: change })
      setEdited((e) => ({ ...e, [x.id]: res }))
    } catch (e) {
      setSaveError(e instanceof LinkError ? e.message : "Couldn't save")
    }
  }
  const [look, setLook] = React.useState<AdrLine | null>(null)
  const [picked, setPicked] = React.useState<string | null>(null)
  const [stream, setStream] = React.useState<string | null>(null)
  const [streamError, setStreamError] = React.useState<string | null>(null)
  const lines = data?.lines ?? []
  const open = async (x: AdrLine) => {
    setStreamError(null)
    if (!stream) {
      try {
        const res = await linkFetch<{ url: string }>(token, '/cut-stream')
        setStream(res.url.startsWith('/') ? `${API_URL}${res.url}` : res.url)
      } catch (e) {
        setStreamError(e instanceof LinkError ? e.message : "Couldn't play the cut")
        return
      }
    }
    setLook(x)
  }
  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (look || e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable || t.closest('[role="dialog"]')) return
      const i = lines.findIndex((l) => l.id === picked)
      if (i < 0) return
      if (e.key === ' ' && playable) {
        e.preventDefault()
        void open(lines[i])
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const j = Math.max(0, Math.min(lines.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))
        setPicked(lines[j].id)
      } else if (e.key === 'Escape') setPicked(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })
  if (error) return <p className="text-sm text-status-error">{error}</p>
  if (!data) return <p className="text-sm text-text-tertiary">Loading…</p>
  if (!lines.length) return <p className="text-sm text-text-tertiary">No ADR lines yet.</p>
  const clock = (t: number) => `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`
  return (
    <div className="flex flex-col">
      {streamError && <p className="mb-2 text-sm text-status-error">{streamError}</p>}
      {saveError && <p className="mb-2 text-sm text-status-error">{saveError}</p>}
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full min-w-[900px] border-collapse text-left text-sm">
          <thead className="bg-bg-secondary text-[11px] uppercase tracking-wide text-text-tertiary">
            <tr>
              <th className="w-[8.5rem] px-2 py-2" />
              <th className="px-2 py-2">#</th>
              <th className="px-2 py-2">In</th>
              <th className="px-2 py-2">Dur</th>
              <th className="px-2 py-2">Character</th>
              <th className="px-2 py-2">Actor</th>
              <th className="px-2 py-2">Line</th>
              <th className="px-2 py-2">Reason</th>
              <th className="px-2 py-2">Scene</th>
              <th className="px-2 py-2">Status</th>
              <th className="px-2 py-2">Notes</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((x) => {
              const st = ADR_STATUS[x.status] ?? ADR_STATUS.to_record
              return (
                <tr
                  key={x.id}
                  onClick={() => setPicked(x.id)}
                  onDoubleClick={() => playable && void open(x)}
                  className={cn('border-t border-border align-top hover:bg-white/[0.04]', picked === x.id && 'bg-white/[0.07] hover:bg-white/[0.07]')}
                >
                  <td className="px-2 py-1.5">
                    <button
                      type="button"
                      disabled={!playable}
                      onClick={() => { setPicked(x.id); void open(x) }}
                      className="group relative block aspect-video w-[7.5rem] overflow-hidden rounded-md bg-black/40"
                      aria-label={`Play ${x.number}`}
                    >
                      <LinkStill token={token} cut={null} seconds={x.thumb_t ?? Math.min(x.t_out, x.t_in + 0.5)} fill />
                      {playable && (
                        <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/40">
                          <Play className="h-4 w-4 text-white opacity-0 drop-shadow group-hover:opacity-100" />
                        </span>
                      )}
                    </button>
                  </td>
                  <td className="px-2 py-2 font-mono text-xs">{x.number}</td>
                  <td className="px-2 py-2 font-mono text-xs text-text-secondary">{clock(x.t_in)}</td>
                  <td className="px-2 py-2 font-mono text-xs text-text-tertiary">{(x.t_out - x.t_in).toFixed(1)}s</td>
                  <td className="px-2 py-2 font-medium">{x.character}</td>
                  <td className="px-2 py-2 text-text-secondary">{canEdit ? <Field value={x.actor} placeholder="Actor" onSave={(v) => void saveLine(x, { actor: v })} /> : x.actor}</td>
                  <td className="max-w-[28rem] whitespace-pre-wrap px-2 py-2">{x.line}</td>
                  <td className="px-2 py-2 text-text-secondary">{ADR_REASON[x.reason] ?? x.reason}</td>
                  <td className="px-2 py-2 text-text-secondary">{x.scene}</td>
                  <td className="px-2 py-2">
                    {canEdit ? (
                      <select
                        aria-label="Status"
                        value={x.status}
                        onChange={(e) => void saveLine(x, { status: e.target.value })}
                        className={cn('rounded-full border-0 px-2.5 py-1 text-xs', st.className)}
                      >
                        {Object.entries(ADR_STATUS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className={cn('rounded-full px-2.5 py-1 text-xs', st.className)}>{st.label}</span>
                    )}
                  </td>
                  <td className="whitespace-pre-wrap px-2 py-2 text-text-secondary">
                    {canEdit ? <Field value={x.notes} placeholder="Notes" onSave={(v) => void saveLine(x, { notes: v })} /> : x.notes}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {look && stream && (
        <ShotPreview
          assetId=""
          versionId={undefined}
          src={stream}
          fps={24}
          pad={2}
          simple
          note="ADR line · 2 s either side"
          shot={{ key: look.id, title: `${look.number}${look.character ? ` · ${look.character}` : ''}`, subtitle: look.line, start: look.t_in, end: look.t_out }}
          onClose={() => setLook(null)}
        />
      )}
    </div>
  )
}
