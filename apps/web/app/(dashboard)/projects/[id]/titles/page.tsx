'use client'

/**
 * Titles and credits (fork): one list per project. Sections (opening titles,
 * main title, end cards, end crawl…) of credits, each a role and its names;
 * looks to draw them with, judged over a still from any cut; the end crawl
 * as it will roll. Exports: PDF list (print), PNG cards with transparency
 * (.zip) and the end crawl as one tall PNG. Saved versions keep the list as
 * it was for a cut. AI tidies pasted credits, suggests looks and proofreads.
 */
import * as React from 'react'
import Link from 'next/link'
import { useSearchParams, useRouter } from 'next/navigation'
import useSWR from 'swr'
import * as Popover from '@radix-ui/react-popover'
import * as Dialog from '@radix-ui/react-dialog'
import {
  AlertTriangle, ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, Download, Film, History, ImageDown, Loader2, Palette,
  Play, Plus, Printer, Redo2, RotateCcw, Save, Shuffle, Sparkles, Trash2, Undo2, Wand2, X,
} from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { useAiStatus } from '@/components/review/smart-cleanup'
import { useEditHistory, cutLabel, type CutInfo } from '@/lib/edit-history'
import {
  DEFAULT_LOOK, FONTS, SECTION_KINDS, canvasBlob, defaultLook, downloadBlob, drawCard, drawCrawl, fontsReady, linkTitleFonts,
  lookFor, newId, randomLook, safeName, saveTitles, titlesKey, zip,
  type Look, type TitleItem, type TitleSection, type TitlesDoc, type TitlesState, type TitleVersion,
} from '@/lib/titles'
import { cn } from '@/lib/utils'
import { PresenceBar } from '@/components/shared/presence-bar'
import { CopyToProject } from '@/components/shared/copy-to-project'
import { useCollab } from '@/lib/collab'
import { useVideoPlayer } from '@/hooks/use-video-player'

type Member = { user_id: string; role: string }
type Issue = { item_id: string | null; kind: string; message: string }
type Still = { asset_id: string; version_id: string | null; t: number }

const panel = 'rounded-xl border border-border bg-bg-secondary/40'
const input =
  'w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-sm text-text-primary outline-none placeholder:text-text-tertiary/60 hover:border-border focus:border-accent focus:bg-bg-secondary'
const menuBox = 'z-50 rounded-xl border border-white/10 bg-[#1a1a1f] p-1.5 shadow-2xl'
const menuItem = 'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-text-primary hover:bg-white/5 disabled:opacity-40'

export default function TitlesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = React.use(params)
  const router = useRouter()
  const versionId = useSearchParams().get('version')
  const { user, isSuperAdmin } = useAuthStore()
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const { data: project } = useSWR<{ name: string; is_workspace?: boolean }>(`/projects/${projectId}`, (k: string) => api.get<{ name: string; is_workspace?: boolean }>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const canEdit = (role === 'owner' || role === 'editor') && !versionId
  const { data: ai } = useAiStatus()
  const cuts = useEditHistory(projectId)

  const { data: server, mutate } = useSWR<TitlesState>(titlesKey(projectId), (k: string) => api.get<TitlesState>(k), {
    revalidateOnFocus: false,
  })
  const { data: versionData } = useSWR<TitleVersion & { doc: TitlesDoc }>(
    versionId ? `/projects/${projectId}/titles/versions/${versionId}` : null,
    (k: string) => api.get<TitleVersion & { doc: TitlesDoc }>(k),
  )
  const { data: versions, mutate: mutateVersions } = useSWR<TitleVersion[]>(
    `/projects/${projectId}/titles/versions`,
    (k: string) => api.get<TitleVersion[]>(k),
  )

  // The list being edited; saved a moment after each change.
  const [doc, setDoc] = React.useState<TitlesDoc | null>(null)
  const [rev, setRev] = React.useState(0)
  const [seenServer, setSeenServer] = React.useState<TitlesState | undefined>(undefined)
  if (server && server !== seenServer) {
    setSeenServer(server)
    if (!doc) {
      setDoc(normalise(server.doc))
      setRev(server.rev)
    }
  }
  const shown: TitlesDoc | null = versionId ? (versionData ? normalise(versionData.doc) : null) : doc

  const [saving, setSaving] = React.useState<'idle' | 'pending' | 'saving' | 'saved' | 'conflict' | 'error'>('idle')
  const [error, setError] = React.useState<string | null>(null)
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const latest = React.useRef<{ doc: TitlesDoc | null; rev: number }>({ doc: null, rev: 0 })
  React.useEffect(() => {
    latest.current = { doc, rev }
  })

  const flush = async () => {
    const { doc: d, rev: r } = latest.current
    if (!d) return
    setSaving('saving')
    try {
      const res = await saveTitles(projectId, d, r)
      setRev(res.rev)
      latest.current.rev = res.rev
      setSaving('saved')
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setSaving('conflict')
      else {
        setSaving('error')
        setError(err instanceof ApiError ? err.detail : "Couldn't save the titles")
      }
    }
  }

  // Undo / redo of the whole list (fork): up to 100 steps this session.
  const undoStack = React.useRef<TitlesDoc[]>([])
  const redoStack = React.useRef<TitlesDoc[]>([])
  const [counts, setCounts] = React.useState({ undo: 0, redo: 0 })
  const change = (fn: (d: TitlesDoc) => TitlesDoc) => {
    if (!canEdit || !doc) return
    undoStack.current.push(doc)
    if (undoStack.current.length > 100) undoStack.current.shift()
    redoStack.current = []
    setCounts({ undo: undoStack.current.length, redo: 0 })
    setDoc(fn(doc))
    setSaving('pending')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), 800)
  }
  React.useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  const step = (back: boolean) => {
    if (!canEdit || !doc) return
    const from = back ? undoStack.current : redoStack.current
    const to = back ? redoStack.current : undoStack.current
    const prev = from.pop()
    if (!prev) return
    to.push(doc)
    setCounts({ undo: undoStack.current.length, redo: redoStack.current.length })
    setDoc(prev)
    setSaving('pending')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), 800)
  }
  // ⌘/Ctrl+Z and ⌘/Ctrl+Shift+Z outside text fields (they keep their own undo).
  React.useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return
      e.preventDefault()
      step(!e.shiftKey)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  const reloadFromServer = async () => {
    const fresh = await mutate()
    if (fresh) {
      setDoc(normalise(fresh.doc))
      setRev(fresh.rev)
      setSaving('idle')
    }
  }

  // Live: who else is here; someone else's save comes in by itself when
  // nothing here is waiting to be saved.
  const savingRef = React.useRef(saving)
  React.useEffect(() => {
    savingRef.current = saving
  })
  const { people } = useCollab({
    kind: 'titles',
    projectId,
    onChanged: () => {
      if (savingRef.current === 'idle' || savingRef.current === 'saved') void reloadFromServer()
    },
  })

  // Selection, preview still, issues.
  const [selected, setSelected] = React.useState<{ section: string; item: string } | null>(null)
  const [lookId, setLookId] = React.useState<string | null>(null)
  const [still, setStill] = React.useState<Still | null>(null)
  const [stillDuration, setStillDuration] = React.useState<number | undefined>(undefined)
  const [issues, setIssues] = React.useState<Issue[] | null>(null)
  const [busy, setBusy] = React.useState<string | null>(null)
  const [crawlOpen, setCrawlOpen] = React.useState(false)
  const [tidyOpen, setTidyOpen] = React.useState(false)

  React.useEffect(() => {
    linkTitleFonts()
  }, [])

  const sec = shown?.sections.find((s) => s.id === selected?.section)
  const item = sec?.items.find((i) => i.id === selected?.item)
  const firstCard = shown?.sections.find((s) => s.kind !== 'end_crawl' && s.items.length)
  const previewSection = sec ?? firstCard
  const previewItem = item ?? firstCard?.items[0]
  const editingLook = shown ? shown.looks.find((l) => l.id === lookId) ?? lookFor(shown, previewSection, previewItem) : null
  const previewStill = previewItem?.still ?? still

  // ── edits ──
  const setSection = (id: string, patch: Partial<TitleSection>) =>
    change((d) => ({ ...d, sections: d.sections.map((s) => (s.id === id ? { ...s, ...patch } : s)) }))
  const setItem = (sid: string, iid: string, patch: Partial<TitleItem>) =>
    change((d) => ({
      ...d,
      sections: d.sections.map((s) =>
        s.id === sid ? { ...s, items: s.items.map((i) => (i.id === iid ? { ...i, ...patch } : i)) } : s,
      ),
    }))
  const addItem = (sid: string) => {
    const it: TitleItem = { id: newId(), role: '', names: [] }
    change((d) => ({ ...d, sections: d.sections.map((s) => (s.id === sid ? { ...s, items: [...s.items, it] } : s)) }))
    setSelected({ section: sid, item: it.id })
  }
  const removeItem = (sid: string, iid: string) =>
    change((d) => ({ ...d, sections: d.sections.map((s) => (s.id === sid ? { ...s, items: s.items.filter((i) => i.id !== iid) } : s)) }))
  const moveItem = (sid: string, iid: string, by: number) =>
    change((d) => ({
      ...d,
      sections: d.sections.map((s) => {
        if (s.id !== sid) return s
        const i = s.items.findIndex((x) => x.id === iid)
        const j = i + by
        if (i < 0 || j < 0 || j >= s.items.length) return s
        const items = [...s.items]
        ;[items[i], items[j]] = [items[j], items[i]]
        return { ...s, items }
      }),
    }))
  const moveSection = (sid: string, by: number) =>
    change((d) => {
      const i = d.sections.findIndex((s) => s.id === sid)
      const j = i + by
      if (i < 0 || j < 0 || j >= d.sections.length) return d
      const sections = [...d.sections]
      ;[sections[i], sections[j]] = [sections[j], sections[i]]
      return { ...d, sections }
    })
  const setLook = (id: string, patch: Partial<Look>) =>
    change((d) => ({ ...d, looks: d.looks.map((l) => (l.id === id ? { ...l, ...patch } : l)) }))
  const addLooks = (looks: Look[]) => {
    change((d) => ({ ...d, looks: [...d.looks, ...looks] }))
    if (looks[0]) setLookId(looks[0].id)
  }

  // ── AI ──
  const runAi = async <T,>(name: string, path: string, body: unknown): Promise<T | null> => {
    setBusy(name)
    setError(null)
    try {
      return await api.post<T>(`/projects/${projectId}/titles/ai/${path}`, body)
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : 'AI request failed')
      return null
    } finally {
      setBusy(null)
    }
  }
  const check = async () => {
    if (saving === 'pending' || saving === 'saving') await flush()
    const res = await runAi<{ issues: Issue[] }>('check', 'check', {})
    if (res) setIssues(res.issues)
  }

  // ── exports ──
  const exportCards = async () => {
    if (!shown) return
    setBusy('png')
    try {
      await fontsReady(shown.looks.length ? shown.looks : [defaultLook()])
      const canvas = document.createElement('canvas')
      canvas.width = 1920
      canvas.height = 1080
      const ctx = canvas.getContext('2d')!
      const files: { name: string; blob: Blob }[] = []
      let n = 0
      for (const s of shown.sections) {
        if (s.kind === 'end_crawl') continue
        for (const it of s.items) {
          n += 1
          drawCard(ctx, 1920, 1080, lookFor(shown, s, it), it)
          const label = safeName(`${String(n).padStart(3, '0')} ${it.role || it.names[0] || 'card'}`)
          files.push({ name: `${safeName(s.name)}/${label}.png`, blob: await canvasBlob(canvas) })
        }
      }
      if (!files.length) {
        setError('No title cards to export yet (the end crawl exports on its own).')
        return
      }
      downloadBlob(await zip(files), `${safeName(project?.name ?? 'titles')} title cards.zip`)
    } finally {
      setBusy(null)
    }
  }
  const exportCrawl = async () => {
    if (!shown) return
    setBusy('crawl')
    try {
      const look = crawlLook(shown)
      await fontsReady([look])
      const crawl = shown.sections.filter((s) => s.kind === 'end_crawl')
      const h = drawCrawl(null, 1920, look, crawl)
      const canvas = document.createElement('canvas')
      canvas.width = 1920
      canvas.height = Math.min(h, 32000)
      drawCrawl(canvas.getContext('2d')!, 1920, look, crawl)
      downloadBlob(await canvasBlob(canvas), `${safeName(project?.name ?? 'titles')} end crawl.png`)
    } finally {
      setBusy(null)
    }
  }

  // ── versions ──
  const [saveOpen, setSaveOpen] = React.useState(false)
  const saveVersion = async (label: string, cutId: string | null): Promise<boolean> => {
    if (saving === 'pending' || saving === 'saving') await flush()
    try {
      await api.post(`/projects/${projectId}/titles/versions`, { label, cut_id: cutId })
      void mutateVersions()
      return true
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't save the version")
      return false
    }
  }
  const restore = async (vid: string) => {
    try {
      const res = await api.post<TitlesState>(`/projects/${projectId}/titles/versions/${vid}/restore`, {})
      setDoc(normalise(res.doc))
      setRev(res.rev)
      void mutate(res, { revalidate: false })
      void mutateVersions()
      router.push(`/projects/${projectId}/titles`)
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't restore that version")
    }
  }

  const issueFor = (id: string) => issues?.filter((i) => i.item_id === id) ?? []
  const totalCredits = shown?.sections.reduce((a, s) => a + s.items.length, 0) ?? 0

  return (
    <div className="absolute inset-0 overflow-auto bg-bg-primary">
      <div className="mx-auto max-w-[1500px] px-4 py-5 sm:px-6">
        <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
          <Link href={project?.is_workspace ? '/workspace' : `/projects/${projectId}`} className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
            <ArrowLeft className="h-4 w-4" /> {project?.name ?? 'Project'}
          </Link>
          <div className="flex-1" />
          {canEdit && (
            <span className="flex items-center">
              <button type="button" onClick={() => step(true)} disabled={!counts.undo} title="Undo (⌘Z)" aria-label="Undo"
                className="rounded-md p-1.5 text-text-secondary hover:bg-white/10 disabled:opacity-30">
                <Undo2 className="h-4 w-4" />
              </button>
              <button type="button" onClick={() => step(false)} disabled={!counts.redo} title="Redo (⇧⌘Z)" aria-label="Redo"
                className="rounded-md p-1.5 text-text-secondary hover:bg-white/10 disabled:opacity-30">
                <Redo2 className="h-4 w-4" />
              </button>
            </span>
          )}
          <PresenceBar people={people} />
          <SaveState state={saving} onReload={reloadFromServer} />
          {(role === 'owner' || role === 'editor') && !project?.is_workspace && (
            <Link href={`/projects/${projectId}/tracker-links`} className="text-sm text-accent hover:underline">
              Share
            </Link>
          )}
          {canEdit && !versionId && (
            <SaveVersionButton cuts={cuts ?? []} open={saveOpen} onOpenChange={setSaveOpen} onSave={saveVersion} count={(versions ?? []).length} />
          )}
          {project?.is_workspace && !versionId && (
            <CopyToProject
              currentProjectId={projectId}
              onCopy={async (pid) => {
                const r = await api.post<{ as: 'list' | 'version' }>(`/projects/${projectId}/titles/copy-to`, { project_id: pid })
                return r.as === 'list' ? 'Copied: it is that project’s titles now' : 'That project has titles: saved there as a version'
              }}
            />
          )}
          <VersionsMenu
            projectId={projectId}
            versions={versions ?? []}
            current={versionId}
            canSave={canEdit && !versionId}
            onSaveClick={() => setSaveOpen(true)}
          />
          {canEdit && (
            <Button variant="secondary" size="sm" onClick={() => setTidyOpen(true)}>
              <Wand2 className="mr-1.5 h-3.5 w-3.5" /> Import credits
            </Button>
          )}
          {ai?.enabled && (
            <Button variant="secondary" size="sm" onClick={check} disabled={busy === 'check'}>
              {busy === 'check' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}
              Check
            </Button>
          )}
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button variant="secondary" size="sm" disabled={!shown}>
                {busy === 'png' || busy === 'crawl' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />}
                Export <ChevronDown className="ml-1 h-3.5 w-3.5 opacity-60" />
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="end" sideOffset={6} className={cn(menuBox, 'w-64')}>
                <button type="button" className={menuItem} onClick={() => window.print()}>
                  <Printer className="h-4 w-4 text-text-tertiary" /> Credits list (PDF / print)
                </button>
                <button type="button" className={menuItem} onClick={exportCards} disabled={!!busy}>
                  <Download className="h-4 w-4 text-text-tertiary" /> Title cards, PNG (.zip)
                </button>
                <button type="button" className={menuItem} onClick={exportCrawl} disabled={!!busy}>
                  <Film className="h-4 w-4 text-text-tertiary" /> End crawl, one tall PNG
                </button>
                <p className="px-2.5 pb-1 pt-1.5 text-[11px] text-text-tertiary">
                  PNGs are 1920×1080 (crawl 1920 wide) with a transparent background.
                </p>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>

        <h1 className="text-lg font-semibold text-text-primary print:text-black">Titles &amp; credits</h1>
        <p className="mt-0.5 text-sm text-text-tertiary print:hidden">
          {totalCredits} credit{totalCredits === 1 ? '' : 's'} in {shown?.sections.length ?? 0} sections
        </p>

        {versionId && versionData && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-200 print:hidden">
            <History className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">
              Saved version <b>{versionData.label}</b>
              {versionData.created_at && ` · ${new Date(versionData.created_at).toLocaleString()}`}. Read only.
            </span>
            {(role === 'owner' || role === 'editor') && (
              <button type="button" onClick={() => restore(versionId)} className="inline-flex items-center gap-1 text-amber-100 hover:underline">
                <RotateCcw className="h-3.5 w-3.5" /> Restore this version
              </button>
            )}
            <Link href={`/projects/${projectId}/titles`} className="text-amber-100 hover:underline">
              Back to the current list
            </Link>
          </div>
        )}
        {error && <p className="mt-3 text-sm text-status-error print:hidden">{error}</p>}

        {issues && (
          <div className={cn(panel, 'mt-4 px-4 py-3 print:hidden')}>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-accent" />
              <span className="flex-1 text-sm text-text-primary">
                {issues.length ? `${issues.length} thing${issues.length === 1 ? '' : 's'} to look at` : 'Nothing to flag. Nice.'}
              </span>
              <button type="button" onClick={() => setIssues(null)} className="text-text-tertiary hover:text-text-primary" aria-label="Close">
                <X className="h-4 w-4" />
              </button>
            </div>
            <ul className="mt-2 space-y-1">
              {issues.map((i, n) => {
                const at = i.item_id ? shown?.sections.find((s) => s.items.some((x) => x.id === i.item_id)) : undefined
                return (
                  <li key={n} className="flex items-start gap-2 text-sm">
                    <span className="mt-0.5 rounded bg-amber-500/15 px-1.5 text-[10px] uppercase tracking-wide text-amber-300">{i.kind}</span>
                    <button
                      type="button"
                      disabled={!at}
                      onClick={() => at && i.item_id && setSelected({ section: at.id, item: i.item_id })}
                      className="min-w-0 flex-1 text-left text-text-secondary enabled:hover:text-text-primary"
                    >
                      {i.message}
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        {!shown && <p className="mt-10 text-sm text-text-tertiary">Loading…</p>}

        {shown && (
          <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(380px,560px)] print:block">
            {/* ── The list ── */}
            <div className="space-y-4">
              {shown.sections.map((s, si) => (
                <section key={s.id} className={cn(panel, 'print:border-0 print:bg-transparent')}>
                  <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 print:border-0 print:px-0">
                    <input
                      value={s.name}
                      disabled={!canEdit}
                      onChange={(e) => setSection(s.id, { name: e.target.value })}
                      className={cn(input, 'min-w-0 flex-1 text-[15px] font-semibold print:hidden')}
                    />
                    <h2 className="hidden text-base font-semibold text-black print:block">{s.name}</h2>
                    <select
                      value={s.kind}
                      disabled={!canEdit}
                      onChange={(e) => setSection(s.id, { kind: e.target.value as TitleSection['kind'] })}
                      className="rounded-md border border-border bg-bg-tertiary px-1.5 py-1 text-xs text-text-secondary print:hidden"
                      title="What kind of section"
                    >
                      {SECTION_KINDS.map((k) => (
                        <option key={k.value} value={k.value}>{k.label}</option>
                      ))}
                    </select>
                    {s.kind !== 'end_crawl' && shown.looks.length > 0 && (
                      <select
                        value={s.look ?? ''}
                        disabled={!canEdit}
                        onChange={(e) => setSection(s.id, { look: e.target.value || null })}
                        className="max-w-[9rem] rounded-md border border-border bg-bg-tertiary px-1.5 py-1 text-xs text-text-secondary print:hidden"
                        title="Look for this section's cards"
                      >
                        <option value="">Look: {shown.looks[0]?.name}</option>
                        {shown.looks.map((l) => (
                          <option key={l.id} value={l.id}>Look: {l.name}</option>
                        ))}
                      </select>
                    )}
                    {s.kind === 'end_crawl' && (
                      <button type="button" onClick={() => setCrawlOpen(true)} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-accent hover:bg-accent/10 print:hidden">
                        <Play className="h-3 w-3" /> Play crawl
                      </button>
                    )}
                    {canEdit && (
                      <span className="flex items-center print:hidden">
                        <IconBtn label="Move section up" disabled={si === 0} onClick={() => moveSection(s.id, -1)}><ArrowUp className="h-3.5 w-3.5" /></IconBtn>
                        <IconBtn label="Move section down" disabled={si === shown.sections.length - 1} onClick={() => moveSection(s.id, 1)}><ArrowDown className="h-3.5 w-3.5" /></IconBtn>
                        <IconBtn
                          label="Delete section"
                          onClick={() => {
                            if (s.items.length === 0 || window.confirm(`Delete “${s.name}” and its ${s.items.length} credits?`))
                              change((d) => ({ ...d, sections: d.sections.filter((x) => x.id !== s.id) }))
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </IconBtn>
                      </span>
                    )}
                  </div>
                  <ul className="divide-y divide-border/60 print:divide-y-0">
                    {s.items.map((it, ii) => {
                      const on = selected?.item === it.id
                      const flagged = issueFor(it.id).length > 0
                      return (
                        <li
                          key={it.id}
                          data-collab-row={it.id}
                          onClick={() => setSelected({ section: s.id, item: it.id })}
                          className={cn('group flex items-start gap-2 px-2 py-1.5 print:px-0 print:py-0.5', on && 'bg-accent/10 print:bg-transparent')}
                        >
                          <span className="mt-1.5 w-6 shrink-0 text-right font-mono text-[11px] text-text-tertiary print:hidden">{ii + 1}</span>
                          <div className="grid min-w-0 flex-1 gap-1 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] print:hidden">
                            <input
                              value={it.role}
                              placeholder="Role, e.g. Directed by"
                              disabled={!canEdit}
                              onChange={(e) => setItem(s.id, it.id, { role: e.target.value })}
                              className={cn(input, 'text-text-secondary')}
                            />
                            <NamesField value={it.names} disabled={!canEdit} onSave={(names) => setItem(s.id, it.id, { names })} />
                          </div>
                          <div className="hidden w-full grid-cols-[1fr_1fr] gap-4 text-sm text-black print:grid">
                            <span className="text-right">{it.role}</span>
                            <span>{it.names.join(', ')}</span>
                          </div>
                          {flagged && <AlertTriangle className="mt-1.5 h-3.5 w-3.5 shrink-0 text-amber-400 print:hidden" aria-label="Flagged by Check" />}
                          {canEdit && (
                            <span className="flex shrink-0 items-center opacity-60 group-hover:opacity-100 print:hidden">
                              {s.kind !== 'end_crawl' && shown.looks.length > 1 && (
                                <select
                                  value={it.look ?? ''}
                                  onChange={(e) => setItem(s.id, it.id, { look: e.target.value || null })}
                                  className="mr-1 hidden max-w-[7rem] rounded border border-border bg-bg-tertiary px-1 py-0.5 text-[11px] text-text-secondary sm:block"
                                  title="Look for this card"
                                >
                                  <option value="">Section look</option>
                                  {shown.looks.map((l) => (
                                    <option key={l.id} value={l.id}>{l.name}</option>
                                  ))}
                                </select>
                              )}
                              <IconBtn label="Move up" disabled={ii === 0} onClick={() => moveItem(s.id, it.id, -1)}><ArrowUp className="h-3.5 w-3.5" /></IconBtn>
                              <IconBtn label="Move down" disabled={ii === s.items.length - 1} onClick={() => moveItem(s.id, it.id, 1)}><ArrowDown className="h-3.5 w-3.5" /></IconBtn>
                              <IconBtn label="Delete credit" onClick={() => removeItem(s.id, it.id)}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                            </span>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                  {canEdit && (
                    <button type="button" onClick={() => addItem(s.id)} className="flex w-full items-center gap-1.5 px-4 py-2 text-xs text-accent hover:bg-white/[0.03] print:hidden">
                      <Plus className="h-3.5 w-3.5" /> Add credit
                    </button>
                  )}
                </section>
              ))}
              {canEdit && (
                <button
                  type="button"
                  onClick={() =>
                    change((d) => ({ ...d, sections: [...d.sections, { id: newId(), kind: 'other', name: 'New section', items: [] }] }))
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-border px-3 py-2 text-sm text-text-secondary hover:bg-white/[0.03] print:hidden"
                >
                  <Plus className="h-4 w-4" /> Add section
                </button>
              )}
            </div>

            {/* ── Preview and looks ── */}
            <div className="space-y-4 print:hidden lg:sticky lg:top-4 lg:self-start">
              <div className={cn(panel, 'overflow-hidden')}>
                <ReferenceCompare reference={lookFor(shown, previewSection, previewItem).reference ?? editingLook?.reference ?? null}>
                  <CardPreview
                    look={lookFor(shown, previewSection, previewItem)}
                    item={previewItem ?? SAMPLE_ITEM}
                    still={previewStill}
                    onDuration={setStillDuration}
                  />
                </ReferenceCompare>
                <StillPicker
                  duration={stillDuration}
                  cuts={cuts ?? []}
                  still={previewStill}
                  onChange={setStill}
                  canPin={canEdit && !!previewItem && !!previewSection}
                  pinned={!!previewItem?.still}
                  onPin={(v) => previewSection && previewItem && setItem(previewSection.id, previewItem.id, { still: v })}
                />
              </div>

              <div className={cn(panel, 'px-3 py-3')}>
                <div className="mb-2 flex items-center gap-2">
                  <Palette className="h-4 w-4 text-text-tertiary" />
                  <span className="flex-1 text-sm font-medium text-text-primary">Looks</span>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => addLooks([{ ...(editingLook ?? defaultLook()), id: newId(), name: shown.looks.length ? `${editingLook?.name ?? 'Look'} copy` : 'Clean centred' }])}
                      className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
                    >
                      <Plus className="h-3 w-3" /> New look
                    </button>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        const l = randomLook()
                        if (editingLook && shown.looks.some((x) => x.id === editingLook.id)) {
                          const { id: _id, ...rest } = l
                          void _id
                          setLook(editingLook.id, { ...rest, name: editingLook.name })
                        } else addLooks([l])
                      }}
                      title="Shuffle the selected look (or make a random one). Undo goes back."
                      className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
                    >
                      <Shuffle className="h-3 w-3" /> Shuffle
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {shown.looks.map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => setLookId(l.id)}
                      style={{ fontFamily: `"${l.font}"` }}
                      className={cn('rounded-full px-3 py-1 text-xs', editingLook?.id === l.id ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover')}
                    >
                      {l.name}
                    </button>
                  ))}
                  {shown.looks.length === 0 && <p className="text-xs text-text-tertiary">No looks yet: cards use a clean centred default.</p>}
                </div>
                {canEdit && ai?.enabled && (
                  <Inspire
                    busy={busy === 'inspire'}
                    onAsk={async (url) => {
                      const res = await runAi<{ looks: Look[] }>('inspire', 'inspire', { url, count: 3 })
                      if (res?.looks.length) addLooks(res.looks)
                    }}
                  />
                )}
                {editingLook?.note && (
                  <p className="mt-2 text-[11px] text-text-tertiary">
                    {editingLook.note}
                    {editingLook.source && (
                      <>
                        {' '}
                        <a href={editingLook.source} target="_blank" rel="noreferrer" className="text-accent hover:underline">Source</a>
                      </>
                    )}
                  </p>
                )}
                {canEdit && ai?.enabled && <SuggestLooks busy={busy === 'looks'} onAsk={async (prompt) => {
                  const res = await runAi<{ looks: Look[] }>('looks', 'looks', { prompt, count: 3 })
                  if (res?.looks.length) addLooks(res.looks)
                }} />}
                {canEdit && editingLook && shown.looks.some((l) => l.id === editingLook.id) && (
                  <LookEditor
                    look={editingLook}
                    onChange={(p) => setLook(editingLook.id, p)}
                    onDelete={() => {
                      change((d) => ({
                        ...d,
                        looks: d.looks.filter((l) => l.id !== editingLook.id),
                        sections: d.sections.map((s) => ({
                          ...s,
                          look: s.look === editingLook.id ? null : s.look,
                          items: s.items.map((i) => (i.look === editingLook.id ? { ...i, look: null } : i)),
                        })),
                      }))
                      setLookId(null)
                    }}
                    onUseForCrawl={() => change((d) => ({ ...d, crawl: { ...d.crawl, look: editingLook.id } }))}
                    isCrawl={crawlLook(shown).id === editingLook.id}
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {crawlOpen && shown && (
        <CrawlPlayer
          doc={shown}
          canEdit={canEdit}
          onSeconds={(seconds) => change((d) => ({ ...d, crawl: { ...d.crawl, seconds } }))}
          onClose={() => setCrawlOpen(false)}
        />
      )}
      {tidyOpen && (
        <TidyDialog
          busy={busy === 'tidy'}
          ai={!!ai?.enabled}
          onClose={() => setTidyOpen(false)}
          onImport={async (source, mode) => {
            const form = new FormData()
            if (source.kind === 'paste') form.append('file', new Blob([source.text], { type: 'text/plain' }), 'pasted.txt')
            else if (source.kind === 'file') form.append('file', source.file, source.file.name)
            else form.append('url', source.url)
            setBusy('tidy')
            setError(null)
            try {
              const res = await api.upload<{ sections: TitleSection[] }>(`/projects/${projectId}/titles/import`, form)
              if (!res.sections.length) {
                setError('Nothing that looks like credits was found in that.')
                return
              }
              change((d) => (mode === 'replace' ? { ...d, sections: res.sections } : mergeSections(d, res.sections)))
              setTidyOpen(false)
            } catch (err) {
              setError(err instanceof ApiError ? err.detail : 'Import failed')
            } finally {
              setBusy(null)
            }
          }}
        />
      )}
    </div>
  )
}

// ── helpers ─────────────────────────────────────────────────────────────

const SAMPLE_ITEM = { role: 'Directed by', names: ['Your Name'] }

function normalise(d: Partial<TitlesDoc> | undefined): TitlesDoc {
  return {
    sections: (d?.sections ?? []).map((s) => ({ ...s, items: (s.items ?? []).map((i) => ({ ...i, names: i.names ?? [] })) })),
    looks: d?.looks ?? [],
    crawl: { seconds: 120, ...(d?.crawl ?? {}) },
  }
}

function crawlLook(doc: TitlesDoc): Look {
  return doc.looks.find((l) => l.id === doc.crawl.look) ?? doc.looks[0] ?? DEFAULT_LOOK
}

/** Tidied credits added into the sections of the same kind (new ones at the end). */
function mergeSections(d: TitlesDoc, incoming: TitleSection[]): TitlesDoc {
  const sections = d.sections.map((s) => ({ ...s, items: [...s.items] }))
  for (const s of incoming) {
    const into = sections.find((x) => x.kind === s.kind && s.kind !== 'other')
    if (into) into.items.push(...s.items)
    else sections.push(s)
  }
  return { ...d, sections }
}

function IconBtn({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-tertiary hover:bg-white/10 hover:text-text-primary disabled:opacity-30"
    >
      {children}
    </button>
  )
}

function SaveState({ state, onReload }: { state: string; onReload: () => void }) {
  if (state === 'conflict')
    return (
      <span className="text-xs text-amber-300">
        Someone else saved meanwhile.{' '}
        <button type="button" onClick={onReload} className="underline">Load theirs</button>
      </span>
    )
  const text = { pending: 'Unsaved…', saving: 'Saving…', saved: 'Saved', error: 'Not saved' }[state]
  return text ? <span className={cn('text-xs', state === 'error' ? 'text-status-error' : 'text-text-tertiary')}>{text}</span> : null
}

/** Names, one per line; saved when the field loses focus. */
function NamesField({ value, disabled, onSave }: { value: string[]; disabled?: boolean; onSave: (v: string[]) => void }) {
  const joined = value.join('\n')
  const [draft, setDraft] = React.useState(joined)
  const [seen, setSeen] = React.useState(joined)
  if (joined !== seen) {
    setSeen(joined)
    setDraft(joined)
  }
  return (
    <textarea
      value={draft}
      rows={Math.max(1, Math.min(6, draft.split('\n').length))}
      placeholder="Name (one per line)"
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const next = draft.split('\n').map((n) => n.trim()).filter(Boolean)
        if (next.join('\n') !== joined) onSave(next)
      }}
      className={cn(input, 'resize-none font-medium')}
    />
  )
}

/** A card drawn over a still, as it will look. */
function CardPreview({
  look,
  item,
  still,
  onDuration,
}: {
  look: Look
  item: Pick<TitleItem, 'role' | 'names'>
  still: Still | null
  onDuration?: (seconds: number) => void
}) {
  const ref = React.useRef<HTMLCanvasElement>(null)
  // The picture comes straight from the review stream (fast to seek), not a
  // frame grab from the original. The version the cut was imported with,
  // or the video's newest if that one can't play.
  const withVersion = still?.version_id ? `/assets/${still.asset_id}/stream?version_id=${still.version_id}` : null
  const { data: stream, error: streamError } = useSWR<{ url: string }>(
    withVersion,
    (k: string) => api.get<{ url: string }>(k),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  const { data: fallback, error: fallbackError } = useSWR<{ url: string }>(
    streamError && still ? `/assets/${still.asset_id}/stream` : null,
    (k: string) => api.get<{ url: string }>(k),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  const raw = stream?.url ?? fallback?.url ?? null
  const src = raw ? (raw.startsWith('/') ? `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}${raw}` : raw) : null
  const player = useVideoPlayer(src, { detached: true })
  const { videoRef } = player
  const [ready, setReady] = React.useState(false)
  const [seenSrc, setSeenSrc] = React.useState(src)
  if (src !== seenSrc) {
    setSeenSrc(src)
    setReady(false)
  }
  const t = still?.t ?? 0
  React.useEffect(() => {
    const v = videoRef.current
    if (!v || !src) return
    const go = () => {
      if (v.duration && Number.isFinite(v.duration)) onDuration?.(v.duration)
      v.currentTime = Math.min(t, Math.max(0, (v.duration || t) - 0.1))
    }
    const shown = () => setReady(true)
    v.addEventListener('seeked', shown)
    if (v.readyState >= 1) go()
    else v.addEventListener('loadedmetadata', go, { once: true })
    return () => {
      v.removeEventListener('loadedmetadata', go)
      v.removeEventListener('seeked', shown)
    }
  }, [videoRef, src, t, onDuration])
  const stillError =
    still && streamError && fallbackError
      ? fallbackError instanceof ApiError
        ? fallbackError.detail
        : "Couldn't load that video"
      : null

  const [fontTick, setFontTick] = React.useState(0)
  React.useEffect(() => {
    let alive = true
    void fontsReady([look]).then(() => alive && setFontTick((n) => n + 1))
    return () => {
      alive = false
    }
  }, [look])
  React.useEffect(() => {
    const c = ref.current
    if (!c) return
    drawCard(c.getContext('2d')!, c.width, c.height, look, item)
  }, [look, item, fontTick])
  return (
    <div className="group relative aspect-video w-full bg-black">
      {src && (
        <video
          ref={videoRef}
          muted
          playsInline
          preload="auto"
          className={cn('absolute inset-0 h-full w-full object-cover transition-opacity', ready ? 'opacity-100' : 'opacity-0')}
        />
      )}
      {still && !ready && !stillError && (
        <span className="absolute left-2 top-2 rounded bg-black/60 px-2 py-0.5 text-[11px] text-white/70">Loading the picture…</span>
      )}
      {stillError && (
        <span className="absolute left-2 top-2 rounded bg-black/70 px-2 py-0.5 text-[11px] text-amber-300">{stillError}</span>
      )}
      <canvas ref={ref} width={1280} height={720} className="absolute inset-0 h-full w-full" />
      <StillExport
        withPicture={!!still && ready}
        overBlack={!still}
        render={async (background) => {
          const c = document.createElement('canvas')
          c.width = 1920
          c.height = 1080
          const ctx = c.getContext('2d')!
          if (background === 'black') {
            ctx.fillStyle = '#000'
            ctx.fillRect(0, 0, c.width, c.height)
          } else if (background === 'picture') {
            const shown = videoRef.current
            if (!shown || !shown.videoWidth || !src) throw new Error('The picture is still loading')
            // HLS plays from memory and can be drawn as is; a direct file
            // is fetched again with CORS so the canvas can be saved.
            const v = src.includes('.m3u8') ? shown : await corsFrame(src, shown.currentTime)
            // Cover the frame, as the preview does.
            const scale = Math.max(c.width / v.videoWidth, c.height / v.videoHeight)
            const dw = v.videoWidth * scale
            const dh = v.videoHeight * scale
            ctx.fillStyle = '#000'
            ctx.fillRect(0, 0, c.width, c.height)
            ctx.drawImage(v, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh)
          }
          await fontsReady([look])
          // drawCard clears first: draw the card on its own layer, then on top.
          const card = document.createElement('canvas')
          card.width = c.width
          card.height = c.height
          drawCard(card.getContext('2d')!, card.width, card.height, look, item)
          ctx.drawImage(card, 0, 0)
          try {
            return await canvasBlob(c)
          } catch {
            throw new Error("The browser won't export this picture (the video is from another site without permission)")
          }
        }}
        name={[item.role, item.names[0]].filter(Boolean).join(' - ') || 'Title'}
      />
    </div>
  )
}

/** One frame of a video file, loaded with CORS so a canvas holding it can
 *  still be saved (the storage allows the app's own address). */
function corsFrame(src: string, t: number): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video')
    v.crossOrigin = 'anonymous'
    v.muted = true
    v.preload = 'auto'
    const fail = () => reject(new Error("Couldn't load the picture for export (open FreeFrame at its usual address and try again)"))
    const timer = setTimeout(fail, 20000)
    v.addEventListener('error', () => {
      clearTimeout(timer)
      fail()
    }, { once: true })
    v.addEventListener('loadedmetadata', () => {
      v.currentTime = Math.min(t, Math.max(0, v.duration - 0.05))
    }, { once: true })
    v.addEventListener('seeked', () => {
      clearTimeout(timer)
      resolve(v)
    }, { once: true })
    v.src = src
  })
}

/** Save the card as it looks in the preview: on a transparent background
 *  (to lay over picture in the edit), over black, or over the picture. */
function StillExport({
  withPicture,
  overBlack,
  render,
  name,
}: {
  withPicture: boolean
  overBlack: boolean
  render: (background: 'transparent' | 'black' | 'picture') => Promise<Blob>
  name: string
}) {
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [open, setOpen] = React.useState(false)
  const go = async (background: 'transparent' | 'black' | 'picture') => {
    setBusy(true)
    setError(null)
    try {
      const blob = await render(background)
      const suffix = background === 'transparent' ? ' (transparent)' : background === 'black' ? ' (over black)' : ' (over picture)'
      downloadBlob(blob, `${safeName(name)}${suffix}.png`)
      setOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't export that")
    } finally {
      setBusy(false)
    }
  }
  const item = 'flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-text-primary hover:bg-white/5 disabled:opacity-50'
  return (
    <Popover.Root open={open} onOpenChange={(o) => !busy && setOpen(o)}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-md bg-black/60 px-2 py-1 text-[11px] text-white/85 opacity-80 backdrop-blur hover:bg-black/80 hover:opacity-100 group-hover:opacity-100"
          title="Save this card as an image"
        >
          <ImageDown className="h-3.5 w-3.5" /> Export still
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-64 rounded-xl border border-white/10 bg-[#1a1a1f] p-1.5 shadow-2xl">
          <button type="button" className={item} disabled={busy} onClick={() => go('transparent')}>
            <span>
              Transparent PNG
              <span className="block text-[11px] text-text-tertiary">Just the title, 1920×1080, to lay over picture</span>
            </span>
          </button>
          <button
            type="button"
            className={item}
            disabled={busy || (!withPicture && !overBlack)}
            onClick={() => go(overBlack ? 'black' : 'picture')}
          >
            <span>
              {overBlack ? 'Over black' : 'With the picture'}
              <span className="block text-[11px] text-text-tertiary">
                {overBlack ? 'Pick a cut below to export over its picture' : withPicture ? 'The frame shown, as it looks here' : 'Waiting for the picture to load'}
              </span>
            </span>
          </button>
          {busy && <p className="px-2.5 py-1 text-[11px] text-text-tertiary"><Loader2 className="mr-1 inline h-3 w-3 animate-spin" />Saving…</p>}
          {error && <p className="px-2.5 py-1 text-[11px] text-status-error">{error}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Which cut and moment to judge the card over. */
function StillPicker({
  cuts,
  still,
  onChange,
  canPin,
  pinned,
  onPin,
  duration,
}: {
  duration?: number
  cuts: CutInfo[]
  still: Still | null
  onChange: (s: Still | null) => void
  canPin: boolean
  pinned: boolean
  onPin: (s: Still | null) => void
}) {
  // One entry per video (its latest import).
  const videos = cuts.filter((c, i) => c.version_id && cuts.findIndex((x) => x.asset_id === c.asset_id) === i)
  const t = still?.t ?? 60
  const set = (patch: Partial<Still>) => {
    const base = still ?? (videos[0] ? { asset_id: videos[0].asset_id, version_id: videos[0].version_id, t } : null)
    if (base) onChange({ ...base, ...patch })
  }
  if (!videos.length)
    return <p className="px-3 py-2 text-xs text-text-tertiary">Import an AAF on a cut to judge titles over its pictures.</p>
  const mm = Math.floor(t / 60)
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
      <select
        value={still?.asset_id ?? ''}
        onChange={(e) => {
          const v = videos.find((x) => x.asset_id === e.target.value)
          onChange(v ? { asset_id: v.asset_id, version_id: v.version_id, t } : null)
        }}
        className="max-w-[12rem] rounded-md border border-border bg-bg-tertiary px-1.5 py-1 text-text-secondary"
      >
        <option value="">Over black</option>
        {videos.map((v) => (
          <option key={v.asset_id} value={v.asset_id}>{cutLabel(v).title}</option>
        ))}
      </select>
      {still && (
        <>
          <button type="button" className="rounded px-1.5 py-1 text-text-secondary hover:bg-white/10" onClick={() => set({ t: Math.max(0, t - 10) })}>−10s</button>
          <input
            type="range"
            min={0}
            max={Math.max(1, Math.floor(duration || 7200))}
            step={1}
            value={t}
            onChange={(e) => set({ t: Number(e.target.value) })}
            className="min-w-[6rem] flex-1 accent-[var(--accent)]"
          />
          <button type="button" className="rounded px-1.5 py-1 text-text-secondary hover:bg-white/10" onClick={() => set({ t: duration ? Math.min(duration - 0.1, t + 10) : t + 10 })}>+10s</button>
          <span className="font-mono text-text-tertiary">{mm}:{String(Math.floor(t % 60)).padStart(2, '0')}</span>
        </>
      )}
      {canPin && (still || pinned) && (
        <button
          type="button"
          onClick={() => onPin(pinned ? null : still)}
          className="ml-auto inline-flex items-center gap-1 text-accent hover:underline"
          title="Keep this still with the selected card"
        >
          {pinned ? <><X className="h-3 w-3" /> Unpin still</> : <><Check className="h-3 w-3" /> Pin to this card</>}
        </button>
      )}
    </div>
  )
}

/** The look's reference picture beside the preview, or over it to line
 *  things up (opacity slider). */
function ReferenceCompare({ reference, children }: { reference: string | null; children: React.ReactNode }) {
  const [mode, setMode] = React.useState<'side' | 'overlay' | 'off'>('side')
  const [opacity, setOpacity] = React.useState(50)
  if (!reference) return <>{children}</>
  return (
    <div>
      <div className="flex items-center gap-1.5 border-b border-white/10 px-3 py-1.5 text-[11px] text-text-tertiary">
        <span className="flex-1">Reference</span>
        {(['side', 'overlay', 'off'] as const).map((m) => (
          <button key={m} type="button" onClick={() => setMode(m)}
            className={cn('rounded px-2 py-0.5', mode === m ? 'bg-accent text-text-inverse' : 'hover:bg-white/10')}>
            {m === 'side' ? 'Side by side' : m === 'overlay' ? 'Overlay' : 'Hide'}
          </button>
        ))}
        {mode === 'overlay' && (
          <input type="range" min={10} max={90} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} className="w-20 accent-[var(--accent)]" aria-label="Reference opacity" />
        )}
      </div>
      {mode === 'side' ? (
        <div className="grid grid-cols-2 gap-px bg-white/10">
          <div className="relative aspect-video bg-black">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={reference} alt="Reference" referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full object-contain" />
          </div>
          <div>{children}</div>
        </div>
      ) : (
        <div className="relative">
          {children}
          {mode === 'overlay' && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={reference} alt="" referrerPolicy="no-referrer" className="pointer-events-none absolute inset-0 h-full w-full object-cover" style={{ opacity: opacity / 100 }} />
          )}
        </div>
      )}
    </div>
  )
}

const FONTS_IN_USE = 'https://fontsinuse.com/in/2/formats/15/film-video'

/** Looks from a reference page: browse Fonts In Use's film and video
 *  section, open an entry you like, paste its link. */
function Inspire({ busy, onAsk }: { busy: boolean; onAsk: (url: string) => void }) {
  const [url, setUrl] = React.useState('')
  return (
    <div className="mt-3 rounded-lg border border-white/10 p-2.5">
      <div className="flex items-center gap-2 text-xs">
        <span className="flex-1 font-medium text-text-secondary">Inspiration</span>
        <a href={FONTS_IN_USE} target="_blank" rel="noreferrer" className="text-accent hover:underline">Browse Fonts In Use: film ↗</a>
      </div>
      <form
        className="mt-1.5 flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          if (url.trim()) onAsk(url.trim())
        }}
      >
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Paste a Fonts In Use entry (or any page about a film's titles)"
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary outline-none focus:border-accent"
        />
        <Button type="submit" size="sm" variant="secondary" disabled={busy || !/^https:\/\//.test(url.trim())}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
        </Button>
      </form>
      <p className="mt-1 text-[11px] text-text-tertiary">
        Claude reads the page and looks at its picture, then recreates it as closely as the fonts here allow (e.g.
        Futura → Jost). The picture shows beside the preview to compare, or over it to line things up.
      </p>
    </div>
  )
}

function SuggestLooks({ busy, onAsk }: { busy: boolean; onAsk: (prompt: string) => void }) {
  const [prompt, setPrompt] = React.useState('')
  return (
    <form
      className="mt-3 flex items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        if (prompt.trim()) onAsk(prompt.trim())
      }}
    >
      <input
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder="Describe a look: elegant serif, lower left, warm white…"
        className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary outline-none focus:border-accent"
      />
      <Button type="submit" size="sm" variant="secondary" disabled={busy || !prompt.trim()}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
      </Button>
    </form>
  )
}

function LookEditor({
  look,
  onChange,
  onDelete,
  onUseForCrawl,
  isCrawl,
}: {
  look: Look
  onChange: (p: Partial<Look>) => void
  onDelete: () => void
  onUseForCrawl: () => void
  isCrawl: boolean
}) {
  const row = 'flex items-center gap-2 text-xs text-text-secondary'
  const sel = 'min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-1.5 py-1 text-xs text-text-primary'
  const num = (v: string, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number(v) || lo))
  return (
    <div className="mt-3 space-y-2 border-t border-white/10 pt-3">
      <div className={row}>
        <input value={look.name} onChange={(e) => onChange({ name: e.target.value })} className={cn(sel, 'font-medium')} />
        <button type="button" onClick={onUseForCrawl} disabled={isCrawl} className="whitespace-nowrap text-accent enabled:hover:underline disabled:text-text-tertiary">
          {isCrawl ? 'Crawl look' : 'Use for crawl'}
        </button>
        <IconBtn label="Delete look" onClick={onDelete}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
      </div>
      <p className="pt-1 text-[11px] uppercase tracking-wider text-text-tertiary">Names</p>
      <div className={row}>
        <select value={look.font} onChange={(e) => onChange({ font: e.target.value })} className={sel} style={{ fontFamily: `"${look.font}"` }}>
          {FONTS.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <select value={look.weight} onChange={(e) => onChange({ weight: Number(e.target.value) })} className="rounded-md border border-border bg-bg-tertiary px-1 py-1">
          {[300, 400, 500, 600, 700, 800].map((w) => <option key={w} value={w}>{w}</option>)}
        </select>
        <input type="color" value={look.color} onChange={(e) => onChange({ color: e.target.value })} className="h-7 w-9 rounded border border-border bg-transparent" />
      </div>
      <div className={row}>
        Size <input type="range" min={16} max={160} value={look.size} onChange={(e) => onChange({ size: num(e.target.value, 16, 160) })} className="flex-1 accent-[var(--accent)]" />
        Spacing <input type="range" min={-5} max={40} value={Math.round(look.tracking * 100)} onChange={(e) => onChange({ tracking: Number(e.target.value) / 100 })} className="flex-1 accent-[var(--accent)]" />
        <label className="flex items-center gap-1"><input type="checkbox" checked={look.upper} onChange={(e) => onChange({ upper: e.target.checked })} className="accent-[var(--accent)]" /> CAPS</label>
      </div>
      <p className="pt-1 text-[11px] uppercase tracking-wider text-text-tertiary">Role</p>
      <div className={row}>
        <select value={look.role_font} onChange={(e) => onChange({ role_font: e.target.value })} className={sel} style={{ fontFamily: `"${look.role_font}"` }}>
          {FONTS.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <input type="color" value={look.role_color} onChange={(e) => onChange({ role_color: e.target.value })} className="h-7 w-9 rounded border border-border bg-transparent" />
        <label className="flex items-center gap-1"><input type="checkbox" checked={look.role_upper} onChange={(e) => onChange({ role_upper: e.target.checked })} className="accent-[var(--accent)]" /> CAPS</label>
      </div>
      <div className={row}>
        Size <input type="range" min={10} max={80} value={look.role_size} onChange={(e) => onChange({ role_size: num(e.target.value, 10, 80) })} className="flex-1 accent-[var(--accent)]" />
        <select value={look.stack} onChange={(e) => onChange({ stack: e.target.value as Look['stack'] })} className="rounded-md border border-border bg-bg-tertiary px-1 py-1">
          <option value="role_above">Role above names</option>
          <option value="inline">Role and name on one line</option>
        </select>
      </div>
      <p className="pt-1 text-[11px] uppercase tracking-wider text-text-tertiary">Placement</p>
      <div className={row}>
        {(['left', 'center', 'right'] as const).map((a) => (
          <button key={a} type="button" onClick={() => onChange({ align: a })} className={cn('rounded px-2 py-1', look.align === a ? 'bg-accent text-text-inverse' : 'bg-bg-tertiary hover:bg-bg-hover')}>
            {a}
          </button>
        ))}
        <label className="ml-auto flex items-center gap-1"><input type="checkbox" checked={look.shadow} onChange={(e) => onChange({ shadow: e.target.checked })} className="accent-[var(--accent)]" /> Shadow</label>
      </div>
      <div className={row}>
        Across <input type="range" min={0} max={100} value={look.x} onChange={(e) => onChange({ x: Number(e.target.value) })} className="flex-1 accent-[var(--accent)]" />
        Down <input type="range" min={0} max={100} value={look.y} onChange={(e) => onChange({ y: Number(e.target.value) })} className="flex-1 accent-[var(--accent)]" />
      </div>
      <div className="flex flex-wrap gap-1.5 pt-1">
        {[
          ['Centre', 50, 50, 'center'],
          ['Lower left', 8, 80, 'left'],
          ['Lower right', 92, 80, 'right'],
          ['Upper left', 8, 18, 'left'],
          ['Lower centre', 50, 82, 'center'],
        ].map(([l, x, y, a]) => (
          <button key={l as string} type="button" onClick={() => onChange({ x: x as number, y: y as number, align: a as Look['align'] })} className="rounded-full bg-bg-tertiary px-2.5 py-1 text-[11px] text-text-secondary hover:bg-bg-hover">
            {l}
          </button>
        ))}
      </div>
    </div>
  )
}

function VersionsMenu({
  projectId,
  versions,
  current,
  canSave,
  onSaveClick,
}: {
  projectId: string
  versions: TitleVersion[]
  current: string | null
  canSave: boolean
  onSaveClick: () => void
}) {
  const [open, setOpen] = React.useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button variant="secondary" size="sm">
          <History className="mr-1.5 h-3.5 w-3.5" /> Versions <ChevronDown className="ml-1 h-3.5 w-3.5 opacity-60" />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className={cn(menuBox, 'max-h-[70vh] w-80 overflow-y-auto')}>
          {canSave && (
            <button type="button" className={cn(menuItem, 'border-b border-white/10 text-accent')} onClick={() => { setOpen(false); onSaveClick() }}>
              <Save className="h-3.5 w-3.5" /> Save a version…
            </button>
          )}
          <Link href={`/projects/${projectId}/titles`} onClick={() => setOpen(false)} className={cn(menuItem, !current && 'bg-white/5')}>
            <Check className={cn('h-3.5 w-3.5 text-accent', current && 'invisible')} /> Current list
          </Link>
          {versions.map((v) => (
            <div key={v.id} className="group flex items-center">
              <Link href={`/projects/${projectId}/titles?version=${v.id}`} onClick={() => setOpen(false)} className={cn(menuItem, 'min-w-0 flex-1', current === v.id && 'bg-white/5')}>
                <Check className={cn('h-3.5 w-3.5 shrink-0 text-accent', current !== v.id && 'invisible')} />
                <span className="min-w-0">
                  <span className="block truncate">{v.label}</span>
                  <span className="block truncate text-[11px] text-text-tertiary">
                    {[v.cut_file, v.created_at && new Date(v.created_at).toLocaleDateString()].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </Link>
            </div>
          ))}
          {versions.length === 0 && <p className="px-2.5 py-2 text-xs text-text-tertiary">No saved versions yet.</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Save a named version of the list (fork): a clear button beside Versions,
 *  with a note on what a version is (the list itself saves as you type). */
function SaveVersionButton({
  cuts,
  open,
  onOpenChange,
  onSave,
  count,
}: {
  cuts: CutInfo[]
  open: boolean
  onOpenChange: (o: boolean) => void
  onSave: (label: string, cutId: string | null) => Promise<boolean>
  count: number
}) {
  const latest = cuts[0] ?? null
  const [label, setLabel] = React.useState('')
  const [cut, setCut] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [done, setDone] = React.useState<string | null>(null)
  const chosenCut = cut ?? latest?.id ?? ''
  const suggested = latest ? `${cutLabel(latest).title}` : `Version ${count + 1}`
  const save = async () => {
    const name = label.trim() || suggested
    setBusy(true)
    const ok = await onSave(name, chosenCut || null)
    setBusy(false)
    if (ok) {
      setDone(name)
      setLabel('')
      onOpenChange(false)
      setTimeout(() => setDone(null), 4000)
    }
  }
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <Button size="sm" title="Keep the list as it is now as a named version you can come back to">
          {done ? <Check className="mr-1.5 h-3.5 w-3.5" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
          {done ? `Saved “${done.length > 18 ? `${done.slice(0, 17)}…` : done}”` : 'Save version'}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className={cn(menuBox, 'w-80 space-y-2 p-3')}>
          <p className="text-sm font-medium text-text-primary">Save a version</p>
          <p className="text-[11px] leading-snug text-text-tertiary">
            Your edits already save as you type. A version is a named copy of the list as it is now (for a cut, a festival, a delivery), kept under Versions to look at or go back to.
          </p>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <input
              autoFocus
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={suggested}
              className="h-8 w-full rounded-md border border-border bg-bg-tertiary px-2 text-sm text-text-primary outline-none focus:border-accent"
            />
            {cuts.length > 0 && (
              <select value={chosenCut} onChange={(e) => setCut(e.target.value)} className="h-8 w-full rounded-md border border-border bg-bg-tertiary px-1.5 text-xs text-text-secondary">
                <option value="">For no particular cut</option>
                {cuts.map((c) => {
                  const l = cutLabel(c)
                  return <option key={c.id} value={c.id}>For {l.title} · {l.detail}</option>
                })}
              </select>
            )}
            <Button type="submit" size="sm" className="w-full" disabled={busy}>
              {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
              Save version
            </Button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

type ImportSource = { kind: 'paste'; text: string } | { kind: 'file'; file: File } | { kind: 'link'; url: string }

function TidyDialog({
  busy,
  ai,
  onClose,
  onImport,
}: {
  busy: boolean
  ai: boolean
  onClose: () => void
  onImport: (source: ImportSource, mode: 'add' | 'replace') => void
}) {
  const [tab, setTab] = React.useState<'paste' | 'file' | 'link'>('paste')
  const [text, setText] = React.useState('')
  const [file, setFile] = React.useState<File | null>(null)
  const [url, setUrl] = React.useState('')
  const [mode, setMode] = React.useState<'add' | 'replace'>('add')
  const ready = tab === 'paste' ? !!text.trim() : tab === 'file' ? !!file : /docs\.google\.com\/(document|spreadsheets)\//.test(url)
  const go = () =>
    onImport(tab === 'paste' ? { kind: 'paste', text } : tab === 'file' ? { kind: 'file', file: file! } : { kind: 'link', url }, mode)
  const tabBtn = (t: typeof tab, label: string) => (
    <button
      type="button"
      onClick={() => setTab(t)}
      className={cn('flex-1 rounded-md py-1.5 text-xs font-medium', tab === t ? 'bg-bg-hover text-text-primary' : 'text-text-tertiary')}
    >
      {label}
    </button>
  )
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 w-[min(640px,94vw)] -translate-x-1/2 -translate-y-1/2 animate-zoom-open rounded-2xl border border-white/10 bg-[#141418] p-5 shadow-2xl">
          <Dialog.Title className="text-base font-semibold text-text-primary">Import credits</Dialog.Title>
          <p className="mt-1 text-sm text-text-tertiary">
            {ai
              ? 'Any scrappy list: a Google Doc or Sheet, a Word or Excel file, deal memo notes. Claude sorts it into sections and roles and keeps every name exactly as written.'
              : 'Lines like “Role: names” or a two-column sheet (role | names) are read as they are. Turn on AI on the server to sort messier lists.'}
          </p>
          <div className="mt-3 flex rounded-lg bg-bg-tertiary p-0.5">
            {tabBtn('paste', 'Paste')}
            {tabBtn('file', 'File')}
            {tabBtn('link', 'Google Doc / Sheet')}
          </div>
          {tab === 'paste' && (
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={12}
              placeholder={'Directed by Jane Doe\nProducers: A. Smith, B. Jones\nDP - Sam Ng\n…'}
              className="mt-3 w-full rounded-lg border border-border bg-bg-secondary p-3 font-mono text-xs text-text-primary outline-none focus:border-accent"
            />
          )}
          {tab === 'file' && (
            <label className="mt-3 flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-text-secondary hover:bg-white/[0.03]">
              <input
                type="file"
                accept=".docx,.xlsx,.xlsm,.csv,.tsv,.txt,.md,.pdf"
                className="hidden"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              {file ? <span className="text-text-primary">{file.name}</span> : 'Choose a Word, Excel, CSV, text or PDF file'}
              <span className="text-xs text-text-tertiary">From Google: File › Download › .docx or .xlsx</span>
            </label>
          )}
          {tab === 'link' && (
            <div className="mt-3 space-y-1.5">
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://docs.google.com/document/d/…"
                className="h-9 w-full rounded-lg border border-border bg-bg-secondary px-3 text-sm text-text-primary outline-none focus:border-accent"
              />
              <p className="text-xs text-text-tertiary">
                Its sharing needs to be “Anyone with the link can view”. For a sheet with several tabs, open the tab you
                want and copy the link from the address bar.
              </p>
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-text-secondary">
            <label className="flex items-center gap-1.5"><input type="radio" checked={mode === 'add'} onChange={() => setMode('add')} className="accent-[var(--accent)]" /> Add to the list</label>
            <label className="flex items-center gap-1.5"><input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} className="accent-[var(--accent)]" /> Replace the list</label>
            <div className="flex-1" />
            <Button variant="secondary" size="sm" onClick={onClose}>Cancel</Button>
            <Button size="sm" disabled={busy || !ready} onClick={go}>
              {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Wand2 className="mr-1.5 h-3.5 w-3.5" />}
              {busy ? (ai ? 'Sorting…' : 'Reading…') : 'Import'}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** The end crawl rolling at the speed it will run. */
function CrawlPlayer({ doc, canEdit, onSeconds, onClose }: { doc: TitlesDoc; canEdit: boolean; onSeconds: (s: number) => void; onClose: () => void }) {
  const ref = React.useRef<HTMLCanvasElement>(null)
  const [height, setHeight] = React.useState(0)
  const [playing, setPlaying] = React.useState(true)
  const [pos, setPos] = React.useState(0)
  const seconds = doc.crawl.seconds || 120
  const look = crawlLook(doc)
  const sections = doc.sections
  const crawl = React.useMemo(() => sections.filter((s) => s.kind === 'end_crawl'), [sections])
  const W = 1280
  React.useEffect(() => {
    let alive = true
    void fontsReady([look]).then(() => {
      const c = ref.current
      if (!alive || !c) return
      const h = Math.min(drawCrawl(null, W, look, crawl), 30000)
      c.width = W
      c.height = h
      drawCrawl(c.getContext('2d')!, W, look, crawl)
      setHeight(h)
    })
    return () => {
      alive = false
    }
  }, [look, crawl])
  React.useEffect(() => {
    if (!playing || !height) return
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = (now - last) / 1000
      last = now
      setPos((p) => (p + dt / seconds >= 1 ? 0 : p + dt / seconds))
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, height, seconds])
  const screenH = (W * 9) / 16
  const travel = Math.max(0, height - screenH)
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80" />
        <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 w-[min(1000px,94vw)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-white/10 bg-[#141418] shadow-2xl">
          <div className="flex items-center gap-2 px-4 py-2.5">
            <Dialog.Title className="flex-1 text-sm font-medium text-text-primary">End crawl</Dialog.Title>
            <Dialog.Close className="rounded-md p-1.5 text-text-tertiary hover:bg-white/10" aria-label="Close"><X className="h-4 w-4" /></Dialog.Close>
          </div>
          <div className="relative aspect-video w-full overflow-hidden bg-black">
            <canvas
              ref={ref}
              className="absolute left-0 top-0 w-full"
              style={{ transform: `translateY(-${height ? (pos * travel * 100) / height : 0}%)`, willChange: 'transform' }}
            />
            {crawl.every((s) => s.items.length === 0) && (
              <p className="absolute inset-0 flex items-center justify-center text-sm text-text-tertiary">Add credits to an End crawl section.</p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-xs text-text-secondary">
            <button type="button" onClick={() => setPlaying((p) => !p)} className="rounded-md bg-bg-tertiary px-2.5 py-1 hover:bg-bg-hover">
              {playing ? 'Pause' : 'Play'}
            </button>
            <button type="button" onClick={() => setPos(0)} className="rounded-md bg-bg-tertiary px-2.5 py-1 hover:bg-bg-hover">From the top</button>
            <input type="range" min={0} max={1000} value={Math.round(pos * 1000)} onChange={(e) => setPos(Number(e.target.value) / 1000)} className="min-w-[8rem] flex-1 accent-[var(--accent)]" />
            <label className="flex items-center gap-1.5">
              Runs
              <input
                type="number"
                min={10}
                max={1200}
                value={seconds}
                disabled={!canEdit}
                onChange={(e) => onSeconds(Math.max(10, Math.min(1200, Number(e.target.value) || 120)))}
                className="w-16 rounded-md border border-border bg-bg-tertiary px-1.5 py-1 text-text-primary"
              />
              seconds
            </label>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
