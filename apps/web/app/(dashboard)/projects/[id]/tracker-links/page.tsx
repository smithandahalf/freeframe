'use client'

/**
 * Tracker links (fork): share the VFX list, music cue sheet and titles on
 * one link, decide who may edit, see everyone who joined, and the log of
 * every change (from the app or a link).
 */
import { matchWords } from '@/lib/tool-search'
import { downloadSheet } from '@/lib/workspace-tools'
import { SessionList } from '@/components/editorial/session-list'
import * as React from 'react'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import Link from 'next/link'
import useSWR, { useSWRConfig } from 'swr'
import { ArrowLeft, Check, ChevronDown, Copy, Link2, Plus, Trash2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useEditHistory, cutLabel } from '@/lib/edit-history'
import { createTrackerLink, deleteTrackerLink, trackerLinkUrl, updateCollaborator, updateTrackerLink, type TrackerChange, type TrackerCollaborator, type TrackerLink, type TrackerLinkChange, autoLinkTitle } from '@/lib/tracker-links'
import { cn } from '@/lib/utils'
import { useRemembered } from '@/lib/use-remembered'

const AREA = { vfx: 'VFX', music: 'Music', titles: 'Titles' } as const

export default function TrackerLinksPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = React.use(params)
  useTrackerCrumbs(projectId) // Projects › {project} › … (fork)
  const { data: project } = useSWR<{ name: string }>(`/projects/${projectId}`, (k: string) => api.get<{ name: string }>(k))
  const { data: links, mutate } = useSWR<TrackerLink[]>(`/projects/${projectId}/tracker-links`, (k: string) => api.get<TrackerLink[]>(k))
  const { data: people, mutate: mutatePeople } = useSWR<TrackerCollaborator[]>(
    `/projects/${projectId}/tracker-collaborators`,
    (k: string) => api.get<TrackerCollaborator[]>(k),
  )
  const [area, setArea] = React.useState<'' | 'vfx' | 'music' | 'titles'>('')
  const [historyQuery,setHistoryQuery]=React.useState('')
  const {mutate:refresh}=useSWRConfig()
  const [restoring,setRestoring]=React.useState(false)
  const [notice,setNotice]=React.useState('')
  const { data: changes, error: historyError, mutate:refreshLog } = useSWR<TrackerChange[]>(
    `/projects/${projectId}/tracker-changes${area ? `?area=${area}` : ''}`,
    (k: string) => api.get<TrackerChange[]>(k),
  )
  async function restore(c:TrackerChange){
    if(restoring||!c.can_restore)return
    if(!window.confirm('Undo '+c.field+' for '+c.target+' across all uses in this project?\n\nRestore '+(c.old||'(empty)')+'\n\nThis adds a new history entry.'))return
    setRestoring(true)
    setNotice('')
    try{
      await api.post('/projects/'+projectId+'/tracker-changes/'+c.id+'/undo',{})
      setNotice('Restored '+c.field+' for '+c.target+'. Undo the new entry to reverse this.')
      const affected=new Set((cuts??[]).flatMap(cut=>['/assets/'+cut.asset_id,'/edit-history/'+cut.id]))
      void refresh(key=>typeof key==='string'&&affected.has(key.slice(0,key.lastIndexOf('/')))&&key.endsWith(c.area==='vfx'?'/vfx':'/cue-sheet'))
    }catch(e){
      setNotice(e instanceof ApiError?e.detail:'Could not verify the change. Check history before trying again.')
    }finally{
      setRestoring(false)
      void refreshLog()
    }
  }
  const filtered=React.useMemo(()=>{
    const matches=matchWords(historyQuery)
    return (changes??[]).filter(c=>matches([c.target,c.field,c.old,c.new,c.who,c.area,c.created_at]))
  },[changes,historyQuery])
  const cuts = useEditHistory(projectId)
  const videos = (cuts ?? []).filter((c, i, all) => all.findIndex((x) => x.asset_id === c.asset_id) === i)
  const [error, setError] = React.useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useRemembered(`ff-tl-history-open:${projectId}`, true)

  const run = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
      void mutate()
      void mutatePeople()
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'That didn’t work')
    }
  }

  return (
    <div className="absolute inset-0 overflow-auto bg-bg-primary">
      <div className="mx-auto max-w-5xl px-4 py-5 sm:px-6">
        <Link href={`/projects/${projectId}`} className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
          <ArrowLeft className="h-4 w-4" /> {project?.name ?? 'Project'}
        </Link>
        <div className="mt-4 flex items-center gap-3">
          <div className="flex-1">
            <h1 className="text-lg font-semibold text-text-primary">Tracker links</h1>
            <p className="text-sm text-text-tertiary">
              The trackers you pick on one link, in tabs. Its title follows what it shares until you rename it. People can ask to edit with their name and
              the edit password; every change is logged below.
            </p>
          </div>
          <Button size="sm" onClick={() => run(() => createTrackerLink(projectId, { title: autoLinkTitle({ include_vfx: true, include_music: true }) }))}>
            <Plus className="mr-1.5 h-3.5 w-3.5" /> New link
          </Button>
        </div>
        {error && <p className="mt-3 text-sm text-status-error">{error}</p>}

        <div className="mt-5 space-y-4">
          {(links ?? []).map((l) => (
            <LinkCard
              // A new title (named for its tabs) starts the field afresh.
              key={`${l.id}:${l.title}`}
              link={l}
              videos={videos}
              projectName={project?.name ?? ''}
              onChange={(c) => run(() => updateTrackerLink(l.id, c))}
              onDelete={() => window.confirm(`Delete “${l.title}”? The link stops working for everyone.`) && run(() => deleteTrackerLink(l.id))}
            />
          ))}
          {links && links.length === 0 && (
            <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-text-tertiary">No tracker links yet.</div>
          )}
        </div>

        <h2 className="mt-10 text-base font-semibold text-text-primary">People</h2>
        <p className="text-sm text-text-tertiary">Everyone who opened a tracker link with their name.</p>
        <ul className="mt-3 divide-y divide-border rounded-xl border border-border">
          {(people ?? []).map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
              <span className="min-w-0 flex-1">
                <span className={cn('font-medium text-text-primary', p.revoked && 'line-through opacity-60')}>{p.name}</span>
                <span className="ml-2 text-xs text-text-tertiary">
                  via {p.link_title} · {p.edits} edit{p.edits === 1 ? '' : 's'}
                  {p.last_seen_at && ` · last seen ${new Date(p.last_seen_at).toLocaleString()}`}
                </span>
              </span>
              <label className="flex items-center gap-1.5 text-xs text-text-secondary">
                <input type="checkbox" className="accent-[var(--accent)]" checked={p.can_edit} disabled={p.revoked}
                  onChange={(e) => run(() => updateCollaborator(p.id, { can_edit: e.target.checked }))} />
                Can edit
              </label>
              <button type="button" onClick={() => run(() => updateCollaborator(p.id, { revoked: !p.revoked }))} className="text-xs text-accent hover:underline">
                {p.revoked ? 'Let back in' : 'Remove'}
              </button>
            </li>
          ))}
          {people && people.length === 0 && <li className="px-4 py-3 text-sm text-text-tertiary">No one yet.</li>}
        </ul>

        <div className="mt-10 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setHistoryOpen(!historyOpen)}
            aria-expanded={historyOpen}
            className="flex flex-1 items-center gap-1.5 text-left text-base font-semibold text-text-primary"
          >
            <ChevronDown className={cn('h-4 w-4 text-text-tertiary transition-transform', !historyOpen && '-rotate-90')} />
            Change history
            {!historyOpen && changes && <span className="text-xs font-normal text-text-tertiary">· {changes.length} change{changes.length === 1 ? '' : 's'}</span>}
          </button>
          {historyOpen && (['', 'vfx', 'music', 'titles'] as const).map((a) => (
            <button key={a || 'all'} type="button" onClick={() => setArea(a)}
              className={cn('rounded-full px-3 py-1 text-xs', area === a ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover')}>
              {a ? AREA[a] : 'All'}
            </button>
          ))}
        </div>
        {historyOpen&&<div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-text-secondary">
          <input type="search" aria-label="Search tracker history" value={historyQuery} onChange={e=>setHistoryQuery(e.target.value)}
            className="min-w-40 flex-1 rounded border border-border bg-bg-secondary px-3 py-2" placeholder="Find a shot, editor, date or previous value"/>
          <span role="status">{historyError?'History unavailable':changes?filtered.length+' of '+changes.length+' recent edits':'Loading…'}</span>
          <button type="button" className="rounded border border-border px-2 py-1" disabled={!filtered.length}
            onClick={()=>downloadSheet('Tracker-history',[['Date','Area','Target','Field','Before','After','Editor'],
              ...filtered.map(c=>[c.created_at,c.area,c.target,c.field,c.old,c.new,c.who])])}>Export TSV</button>
          {!!filtered.length&&<SessionList project={projectId} label="Queue review"
            items={filtered.map(c=>({title:c.target,source:c.area,detail:c.field+' · '+c.old+' → '+c.new}))}/>}
        </div>}
        {historyOpen&&<p className="mt-2 text-xs text-text-secondary" role="status">{notice||'Undo is available for the latest complete shared VFX and music field edits. It applies across cuts.'}</p>}
        {historyOpen && <ul className="mt-3 divide-y divide-border rounded-xl border border-border">
          {filtered.map((c) => (
            <li key={c.id} className="px-4 py-2.5 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="rounded bg-bg-tertiary px-1.5 text-[10px] uppercase tracking-wide text-text-tertiary">{AREA[c.area]}</span>
                <span className="font-medium text-text-primary">{c.target}</span>
                <span className="text-text-tertiary">{c.field.replace(/^extra:/, '')}</span>
                <span className="ml-auto text-xs text-text-tertiary">
                  <span className={cn(c.guest && 'text-amber-300')}>{c.who}</span>
                  {c.created_at && ` · ${new Date(c.created_at).toLocaleString()}`}
                </span>
              </div>
              <div className="mt-0.5 text-xs">
                <span className="text-red-300/80 line-through">{c.old || '—'}</span>
                <span className="mx-1.5 text-text-tertiary">→</span>
                <span className="text-emerald-300">{c.new || '—'}</span>
                {c.can_restore&&<button type="button" className="ml-3 rounded border border-border px-2 py-1 text-text-primary hover:bg-bg-hover" disabled={restoring}
                  onClick={()=>void restore(c)}>Undo field edit</button>}
              </div>
            </li>
          ))}
          {changes && changes.length === 0 && <li className="px-4 py-3 text-sm text-text-tertiary">No changes yet.</li>}
        </ul>}
      </div>
    </div>
  )
}

function LinkCard({
  link, videos, projectName, onChange: save, onDelete,
}: {
  link: TrackerLink
  projectName: string
  videos: { asset_id: string; asset_name: string; file_name: string; created_at: string | null; id: string; version_id: string | null; sequence_name: string }[]
  onChange: (c: TrackerLinkChange) => void
  onDelete: () => void
}) {
  const [copied, setCopied] = React.useState(false)
  const [title, setTitle] = React.useState(link.title)
  const [pw, setPw] = React.useState('')
  const [editPw, setEditPw] = React.useState('')
  const url = trackerLinkUrl(link.token)
  // The title follows what the link shares (fork), until it's typed by hand:
  // a title is its own once it's none of the ones made for it.
  const cutName = (id: string | null | undefined) => {
    const v = id ? videos.find((x) => x.asset_id === id) : undefined
    return v ? cutLabel(v).title : null
  }
  const madeTitle = (l: Partial<TrackerLink>) => autoLinkTitle(l, cutName(l.asset_id))
  const isMade = [madeTitle(link), 'Trackers', `${projectName} trackers`, `${projectName || 'Project'} trackers`].includes(link.title)
  const onChange = (c: TrackerLinkChange) => {
    if (!isMade || 'title' in c) return save(c)
    const next: Partial<TrackerLink> = { ...link, ...c, asset_id: c.latest_cut ? null : c.asset_id !== undefined ? c.asset_id : link.asset_id }
    const t = madeTitle(next)
    save(t !== link.title ? { ...c, title: t } : c)
  }
  const toggle = (k: keyof TrackerLinkChange, label: string, value: boolean, hint?: string) => (
    <label className="flex items-start gap-2 text-sm text-text-primary" title={hint}>
      <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={value} onChange={(e) => onChange({ [k]: e.target.checked })} />
      <span>{label}{hint && <span className="block text-[11px] text-text-tertiary">{hint}</span>}</span>
    </label>
  )
  const [open, setOpen] = useRemembered(`ff-tl-open:${link.id}`, true)
  return (
    <div className={cn('rounded-xl border bg-bg-secondary/40 p-4', link.enabled ? 'border-border' : 'border-border/60')}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={open ? 'Collapse' : 'Expand'}
          className="rounded-md p-1 text-text-tertiary hover:bg-white/10 hover:text-text-primary"
        >
          <ChevronDown className={cn('h-4 w-4 transition-transform', !open && '-rotate-90')} />
        </button>
        <Link2 className="h-4 w-4 text-text-tertiary" />
        <input value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== link.title && onChange({ title: title.trim() })}
          className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 py-1 text-sm font-semibold text-text-primary outline-none hover:border-border focus:border-accent" />
        <LinkStatus on={link.enabled} password={link.has_password} />
        <button type="button" onClick={() => { void navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500) }}
          className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-text-inverse">
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy link'}
        </button>
        <a href={url} target="_blank" rel="noreferrer" className="text-xs text-accent hover:underline">Open</a>
        <button type="button" onClick={onDelete} aria-label="Delete link" className="rounded-md p-1.5 text-text-tertiary hover:bg-white/10 hover:text-status-error">
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
      {open && (
        <div className="mt-3 grid gap-5 sm:grid-cols-3">
          {/* Access: whether it opens, with what, and who may edit. */}
          <div className="space-y-2">
            {toggle('enabled', 'Link is on', link.enabled)}
            <form onSubmit={(e) => { e.preventDefault(); onChange({ password: pw }); setPw('') }} className="flex gap-1.5">
              <input value={pw} onChange={(e) => setPw(e.target.value)} type="password" placeholder={link.has_password ? 'Password set · change' : 'Password to open (optional)'}
                className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary outline-none focus:border-accent" />
              <Button type="submit" size="sm" variant="secondary" disabled={!pw}>Set</Button>
            </form>
            {link.has_password && <button type="button" onClick={() => onChange({ password: '' })} className="text-xs text-accent hover:underline">Remove password</button>}
            <p className="pt-3 text-[11px] uppercase tracking-wider text-text-tertiary">Editing</p>
            <form onSubmit={(e) => { e.preventDefault(); onChange({ edit_password: editPw, edit_enabled: true }); setEditPw('') }} className="flex gap-1.5">
              <input value={editPw} onChange={(e) => setEditPw(e.target.value)} type="password" placeholder={link.has_edit_password ? 'Edit password set · change' : 'Edit password'}
                className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary outline-none focus:border-accent" />
              <Button type="submit" size="sm" variant="secondary" disabled={!editPw}>Set</Button>
            </form>
            {link.has_edit_password && toggle('edit_enabled', 'People can ask to edit', link.edit_enabled, 'With their name and the edit password')}
            {link.has_edit_password && link.edit_enabled && (() => {
              // Which tabs editors may change (fork); the rest are view only.
              const all = ['vfx', 'music', 'titles', 'adr'] as const
              const names = { vfx: 'VFX', music: 'Music', titles: 'Titles', adr: 'ADR' } as const
              const on = link.edit_tabs ?? [...all]
              return (
                <div className="flex flex-wrap items-center gap-1.5 pl-6">
                  <span className="text-[11px] text-text-tertiary">Editable:</span>
                  {all.map((t) => {
                    const lit = on.includes(t)
                    return (
                      <button
                        key={t}
                        type="button"
                        title={lit ? `${names[t]}: editors can change it. Click to make it view only.` : `${names[t]}: view only. Click to let editors change it.`}
                        onClick={() => {
                          const next = lit ? on.filter((x) => x !== t) : all.filter((x) => on.includes(x) || x === t)
                          onChange({ edit_tabs: next })
                        }}
                        className={cn('rounded-full px-2 py-0.5 text-[11px]', lit ? 'bg-accent-muted text-text-primary' : 'bg-bg-tertiary text-text-tertiary line-through')}
                      >
                        {names[t]}
                      </button>
                    )
                  })}
                </div>
              )
            })()}
            <p className="text-[11px] text-text-tertiary">Editors can change details (status, vendor, titles…), never the cut, and can’t hide or delete anything.</p>
          </div>
          <div className={cn('space-y-2', !link.enabled && 'opacity-60')}>
            <p className="text-[11px] uppercase tracking-wider text-text-tertiary">Tabs</p>
            {toggle('include_vfx', 'VFX list', link.include_vfx)}
            {toggle('include_music', 'Music cue sheet', link.include_music)}
            {toggle('include_titles', 'Titles & credits', link.include_titles)}
            {toggle('include_continuity', 'Continuity', !!link.include_continuity)}
            {toggle('include_adr', 'ADR list', !!link.include_adr)}
            {toggle('include_changes', 'Picture changes', !!link.include_changes, 'This cut against the one before it, with both cuts playing side by side')}
            {toggle('include_cutlist', 'Cut list', !!link.include_cutlist, 'Every picture cut with its clip and source timecode, and the cut to play')}
            {toggle('include_transcript', 'Transcript', !!link.include_transcript, 'The cut’s transcript to read along with it, read only, and the cut to play')}
            <select value={link.asset_id ?? ''} onChange={(e) => onChange(e.target.value ? { asset_id: e.target.value } : { latest_cut: true })}
              className="mt-1 w-full rounded-md border border-border bg-bg-tertiary px-2 py-1.5 text-xs text-text-primary">
              <option value="">Cut: always the newest AAF import</option>
              {videos.map((v) => <option key={v.asset_id} value={v.asset_id}>Cut: {cutLabel(v).title}</option>)}
            </select>
          </div>
          <div className={cn('space-y-2', !link.enabled && 'opacity-60')}>
            <p className="text-[11px] uppercase tracking-wider text-text-tertiary">What they see</p>
            {toggle('show_notes', 'Notes and licence status', link.show_notes, 'Editors always see them')}
            {toggle('allow_history', 'Older cuts', link.allow_history, 'Read-only, from the cut history')}
            {toggle('allow_cut', 'Play the cut (music, continuity, ADR)', !!link.allow_cut, 'A play button on each music cue, continuity scene and ADR line, playing that part of the cut. They can scrub the whole cut.')}
            {toggle('allow_design', 'Title designer', !!link.allow_design, 'The titles tab opens the designer: people try looks and send them to you as a version. Nothing they try goes live.')}
            {toggle('allow_previews', 'Play each VFX shot', link.allow_previews, 'A short clip of each shot with its handles, never the whole cut. Clips are made ahead in the background once the cut’s picture sync is checked (the VFX tracker checks it when you open it after a new AAF).')}
          </div>
        </div>
      )}
    </div>
  )
}

/** Whether the link opens: hard to miss, unlike a checkbox. */
function LinkStatus({ on, password = false }: { on: boolean; password?: boolean }) {
  return (
    <span
      title={on ? (password ? 'Opens with the link and its password' : 'Anyone with the link can open it') : 'The link doesn’t open'}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full font-medium',
        'px-2 py-0.5 text-[11px]',
        on ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30' : 'bg-white/5 text-text-tertiary ring-1 ring-white/10',
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', on ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]' : 'bg-text-tertiary')} />
      {on ? (password ? 'Live · password' : 'Live') : 'Off'}
    </span>
  )
}
