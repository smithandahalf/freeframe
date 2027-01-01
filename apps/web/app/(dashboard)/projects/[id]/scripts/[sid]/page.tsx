'use client'

/**
 * Screenplay editor (fork), in the style of Final Draft and WriterDuet.
 *
 * Each line is an element: scene heading, action, character, parenthetical,
 * dialogue, transition, shot. Enter starts the element that usually comes
 * next (character → dialogue → action…); Tab changes the element (action →
 * character, dialogue → parenthetical…); ⌘/Ctrl+1…7 pick one directly.
 * Character names and scene headings already used are offered as you type
 * (Enter takes the suggestion). Shift+Enter breaks a line inside an element.
 * ⌘/Ctrl+Z undoes. Autosaves; saved drafts; title page; scene navigator;
 * page breaks and scene numbers as they'll print; export to PDF (print),
 * Fountain and Final Draft; import Fountain or Final Draft.
 */
import { sceneMatches } from '@/lib/tool-search'
import { sceneStats } from '@/lib/workspace-tools'
import * as React from 'react'
import { useTrackerCrumbs } from '@/components/editorial/use-tracker-crumbs'
import Link from 'next/link'
import useSWR from 'swr'
import * as Popover from '@radix-ui/react-popover'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowLeft, ChevronDown, Columns2, Download, Highlighter, LayoutGrid, MessageSquare, Search, Wrench, Hash, History, ListTree, Moon, PenLine, Printer, RotateCcw, Sun, Upload, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { effectiveProjectRole } from '@/lib/project-role'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { ProgressLine } from '@/components/shared/progress-line'
import { ScenesDialog, ScriptSyncDialog } from '@/components/scripts/scriptsync-dialog'
import { FindBar } from '@/components/scripts/find-bar'
import { ReportsDialog } from '@/components/scripts/reports-dialog'
import { CompareDialog } from '@/components/scripts/compare-dialog'
import { SceneCards } from '@/components/scripts/scene-cards'
import { cueName, omittedBody, withoutOmitted } from '@/lib/screenplay-tools'
import { applyMeta, applyOps, diffOps, type ScriptMeta } from '@/lib/screenplay-sync'
import { PresenceBar } from '@/components/shared/presence-bar'
import { useCollab } from '@/lib/collab'
import {
  ELEMENTS, NEXT, REV_COLORS, TAB, UPPER, displayNumbers, downloadText, layoutGroups, readScreenplayFile, lockNumbers, markRevisions,
  newElementId, paginate, revHex, shown, toFdx, toFountain,
  type ElementType, type ScreenplayDoc, type ScreenplayFull, type ScreenplayVersion, type ScriptElement, type TitlePage,
} from '@/lib/screenplay'
import { cn } from '@/lib/utils'
import { useRemembered } from '@/lib/use-remembered'
import { useAiStatus } from '@/components/review/smart-cleanup'

type Member = { user_id: string; role: string }

/** Indent and width of each element inside the 6-inch text column. */
const LAYOUT: Record<ElementType, { ml: string; w: string; align?: 'right' }> = {
  scene: { ml: '0%', w: '100%' },
  action: { ml: '0%', w: '100%' },
  shot: { ml: '0%', w: '100%' },
  character: { ml: '36.7%', w: '63.3%' },
  parenthetical: { ml: '26.7%', w: '33.3%' },
  dialogue: { ml: '16.7%', w: '58.3%' },
  transition: { ml: '0%', w: '100%', align: 'right' },
}
/** Inside one column of dual dialogue. */
const DUAL_LAYOUT: Partial<Record<ElementType, { ml: string; w: string }>> = {
  character: { ml: '24%', w: '76%' },
  parenthetical: { ml: '12%', w: '76%' },
  dialogue: { ml: '0%', w: '94%' },
}
const PLACEHOLDER: Record<ElementType, string> = {
  scene: 'INT. LOCATION - DAY',
  action: 'Action…',
  character: 'CHARACTER',
  parenthetical: '(beat)',
  dialogue: 'Dialogue…',
  transition: 'CUT TO:',
  shot: 'CLOSE ON',
}
const SCENE_PREFIXES = ['INT. ', 'EXT. ', 'INT./EXT. ']
const TIMES = ['DAY', 'NIGHT', 'CONTINUOUS', 'LATER', 'MORNING', 'EVENING', 'MOMENTS LATER']

let fontLinked = false
function linkCourier() {
  if (fontLinked || typeof document === 'undefined') return
  fontLinked = true
  const l = document.createElement('link')
  l.rel = 'stylesheet'
  l.href = 'https://fonts.googleapis.com/css2?family=Courier+Prime:ital,wght@0,400;0,700;1,400&display=swap'
  document.head.appendChild(l)
}

type Snapshot = { elements: ScriptElement[]; focus: { id: string; pos: number } | null }

/** Milliseconds now (for grouping keystrokes into one undo step). */
const clockMs = () => Date.now()

export default function ScreenplayPage({ params }: { params: Promise<{ id: string; sid: string }> }) {
  const { id: projectId, sid } = React.use(params)
  useTrackerCrumbs(projectId) // Projects › {project} › … (fork)
  const { user, isSuperAdmin } = useAuthStore()
  const { data: members } = useSWR<Member[]>(`/projects/${projectId}/members`, (k: string) => api.get<Member[]>(k))
  const role = effectiveProjectRole(members?.find((m) => m.user_id === user?.id)?.role, isSuperAdmin) ?? 'viewer'
  const canEdit = role === 'owner' || role === 'editor'
  const { data: server, mutate } = useSWR<ScreenplayFull>(`/screenplays/${sid}`, (k: string) => api.get<ScreenplayFull>(k), {
    revalidateOnFocus: false,
  })
  const { data: versions, mutate: mutateVersions } = useSWR<ScreenplayVersion[]>(
    `/screenplays/${sid}/versions`,
    (k: string) => api.get<ScreenplayVersion[]>(k),
  )

  const [elements, setElements] = React.useState<ScriptElement[] | null>(null)
  const [titlePage, setTitlePage] = React.useState<TitlePage | null>(null)
  const [title, setTitle] = React.useState('')
  const [rev, setRev] = React.useState(0)
  const [revision, setRevision] = React.useState<ScreenplayDoc['revision']>(null)
  const [locked, setLocked] = React.useState(false)
  const [seen, setSeen] = React.useState<ScreenplayFull | undefined>(undefined)
  // Live co-writing (fork): the script as the server last had it, so only
  // this writer's own changes are sent, as element operations.
  const base = React.useRef<{ elements: ScriptElement[]; meta: ScriptMeta; title: string }>({
    elements: [],
    meta: { title_page: null, revision: null, locked: false },
    title: '',
  })
  if (server && server !== seen) {
    setSeen(server)
    if (!elements) {
      setRevision(server.doc.revision ?? null)
      setLocked(!!server.doc.locked)
      setElements(server.doc.elements?.length ? server.doc.elements : [{ id: newElementId(), type: 'scene', text: '' }])
      setTitlePage(server.doc.title_page ?? { title: server.title, credit: 'Written by', author: '', source: '', contact: '', draft: '' })
      setTitle(server.title)
      setRev(server.rev)
    }
  }
  // What the server had when this page loaded: the base for the first save.
  const baseSet = React.useRef(false)
  React.useEffect(() => {
    if (baseSet.current || !server) return
    baseSet.current = true
    base.current = {
      elements: server.doc.elements ?? [],
      meta: { title_page: server.doc.title_page ?? null, revision: server.doc.revision ?? null, locked: !!server.doc.locked },
      title: server.title,
    }
  }, [server])

  React.useEffect(() => {
    linkCourier()
  }, [])
  // Dark paper (fork): remembered in this browser; printing is always white.
  const [dark, setDark] = React.useState(() => {
    try {
      return localStorage.getItem('ff:script-dark') === '1'
    } catch {
      return false
    }
  })
  const toggleDark = () => {
    const next = !dark
    setDark(next)
    try {
      localStorage.setItem('ff:script-dark', next ? '1' : '0')
    } catch {
      // not remembered
    }
  }

  // ── saving ──
  const [saving, setSaving] = React.useState<'idle' | 'pending' | 'saving' | 'saved' | 'conflict' | 'error'>('idle')
  const [error, setError] = React.useState<string | null>(null)
  const [importNote, setImportNote] = React.useState<{ label: string; fraction: number | null } | null>(null)
  // Replacing from a PDF reads it as the Scripts page is set to (Claude or not).
  const { data: ai } = useAiStatus()
  const [withClaude] = useRemembered('ff-script-read-claude', false)
  const latest = React.useRef({ elements: elements ?? [], titlePage, title, rev, revision, locked })
  React.useEffect(() => {
    latest.current = { elements: elements ?? [], titlePage, title, rev, revision, locked }
  })
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const inFlight = React.useRef(false)
  const again = React.useRef(false)
  const behind = React.useRef(false)
  const clientRef = React.useRef('')
  const metaOf = (l: typeof latest.current): ScriptMeta => ({ title_page: l.titlePage, revision: l.revision, locked: l.locked })

  /** Someone else's newer script: put this writer's unsaved changes on top. */
  const rebase = (doc: ScreenplayDoc, newRev: number, title?: string) => {
    const l = latest.current
    const pending = diffOps(base.current.elements, l.elements, base.current.meta, metaOf(l))
    const els = applyOps(doc.elements?.length ? doc.elements : l.elements, pending)
    const meta = applyMeta({ title_page: doc.title_page ?? l.titlePage, revision: doc.revision ?? null, locked: !!doc.locked }, pending)
    base.current = {
      elements: doc.elements ?? [],
      meta: { title_page: doc.title_page ?? null, revision: doc.revision ?? null, locked: !!doc.locked },
      title: title ?? base.current.title,
    }
    // Keep the cursor where it was.
    const ta = document.activeElement instanceof HTMLTextAreaElement ? document.activeElement : null
    const sel = ta ? [ta.selectionStart, ta.selectionEnd] : null
    latest.current = { ...l, elements: els, titlePage: meta.title_page, revision: meta.revision, locked: meta.locked, rev: newRev }
    setElements(els)
    setTitlePage(meta.title_page)
    setRevision(meta.revision)
    setLocked(meta.locked)
    if (title && title !== l.title && base.current.title === l.title) setTitle(title)
    setRev(newRev)
    if (ta && sel) requestAnimationFrame(() => {
      if (document.activeElement === ta) ta.setSelectionRange(Math.min(sel[0], ta.value.length), Math.min(sel[1], ta.value.length))
    })
    return pending.length > 0
  }

  const flush = async (): Promise<void> => {
    const l = latest.current
    if (!l.titlePage) return
    if (inFlight.current) {
      again.current = true
      return
    }
    const meta = metaOf(l)
    const ops = diffOps(base.current.elements, l.elements, base.current.meta, meta)
    const titleChanged = !!l.title && l.title !== base.current.title
    if (!ops.length && !titleChanged) {
      setSaving((s) => (s === 'pending' || s === 'saving' ? 'saved' : s))
      return
    }
    inFlight.current = true
    setSaving('saving')
    const sent = { elements: l.elements, meta, title: l.title }
    try {
      const res = await api.post<{ rev: number; doc: ScreenplayDoc | null; title: string }>(`/screenplays/${sid}/ops`, {
        base_rev: l.rev,
        ops,
        title: titleChanged ? l.title : undefined,
        client: clientRef.current,
      })
      if (res.doc) {
        // Others saved meanwhile: the server's script has theirs and ours.
        base.current = { elements: sent.elements, meta: sent.meta, title: sent.title }
        rebase(res.doc, res.rev, res.title)
      } else {
        base.current = { elements: sent.elements, meta: sent.meta, title: sent.title }
        latest.current.rev = res.rev
        setRev(res.rev)
      }
      setSaving('saved')
    } catch (err) {
      setSaving('error')
      setError(err instanceof ApiError ? err.detail : "Couldn't save")
    } finally {
      inFlight.current = false
    }
    if (behind.current) {
      behind.current = false
      void catchUp()
    }
    if (again.current) {
      again.current = false
      void flush()
    }
  }

  /** Fetch the script others changed and fold it in. */
  const catchUp = async () => {
    if (inFlight.current) {
      behind.current = true
      return
    }
    try {
      const fresh = await api.get<ScreenplayFull>(`/screenplays/${sid}`)
      if (fresh.rev <= latest.current.rev) return
      if (rebase(fresh.doc, fresh.rev, fresh.title)) scheduleSave()
    } catch {
      // next change tries again
    }
  }
  const { people, client } = useCollab({
    kind: 'script',
    projectId,
    assetId: sid,
    enabled: !!elements,
    onChanged: (data) => {
      if (data.sid !== sid || (data.by && data.by === clientRef.current)) return
      if (typeof data.rev === 'number' && data.rev <= latest.current.rev) return
      void catchUp()
    },
  })
  React.useEffect(() => {
    clientRef.current = client
  }, [client])
  const scheduleSave = () => {
    if (!canEdit) return
    setSaving('pending')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), 1200)
  }
  React.useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  // ── undo ──
  const undoStack = React.useRef<Snapshot[]>([])
  const redoStack = React.useRef<Snapshot[]>([])
  const lastTyping = React.useRef(0)
  const remember = (focus: Snapshot['focus'], typing = false) => {
    const now = clockMs()
    if (typing && now - lastTyping.current < 1000) {
      lastTyping.current = now
      return
    }
    lastTyping.current = typing ? now : 0
    undoStack.current.push({ elements: latest.current.elements, focus })
    if (undoStack.current.length > 300) undoStack.current.shift()
    redoStack.current = []
  }

  // ── focus ──
  const refs = React.useRef(new Map<string, HTMLTextAreaElement>())
  const focusReq = React.useRef<{ id: string; pos: number } | null>(null)
  const [active, setActive] = React.useState<string | null>(null)
  React.useLayoutEffect(() => {
    const req = focusReq.current
    if (!req) return
    focusReq.current = null
    const ta = refs.current.get(req.id)
    if (ta) {
      ta.focus()
      const p = Math.min(req.pos, ta.value.length)
      ta.setSelectionRange(p, p)
    }
  })

  const commit = (incoming: ScriptElement[], focus?: { id: string; pos: number }) => {
    let next = incoming
    const rv = latest.current.revision
    if (rv?.on) next = markRevisions(latest.current.elements, next, rv.color)
    if (latest.current.locked) next = lockNumbers(next)
    setElements(next)
    latest.current.elements = next
    if (focus) focusReq.current = focus
    scheduleSave()
  }

  /** Dual dialogue: the speech the cursor is in plays at the same time as
   *  the one before it (or stops doing so). */
  const toggleDual = () => {
    const list = latest.current.elements
    let at = active ? list.findIndex((e) => e.id === active) : -1
    while (at >= 0 && list[at].type !== 'character' && (list[at].type === 'dialogue' || list[at].type === 'parenthetical')) at--
    if (at < 0 || list[at].type !== 'character') {
      setError('Put the cursor in the second of two speeches to make them dual dialogue.')
      return
    }
    const before = list[at - 1]
    if (!list[at].dual && !(before && (before.type === 'dialogue' || before.type === 'parenthetical'))) {
      setError('Dual dialogue needs a speech right before this one.')
      return
    }
    setError(null)
    remember(null)
    commit(list.map((e, k) => (k === at ? { ...e, dual: !e.dual } : e)))
  }

  const els = React.useMemo(() => elements ?? [], [elements])
  const groups = React.useMemo(() => layoutGroups(els), [els])
  const { pageOf, pages } = React.useMemo(() => paginate(els), [els])
  const scenes = React.useMemo(() => displayNumbers({ elements: els, locked }), [els, locked])
  const characters = React.useMemo(() => {
    const set = new Set<string>()
    for (const e of els) if (e.type === 'character' && e.text.trim()) set.add(e.text.trim().toUpperCase().replace(/\s*\(.*$/, ''))
    return Array.from(set).sort()
  }, [els])
  const headings = React.useMemo(() => {
    const set = new Set<string>()
    for (const e of els) if (e.type === 'scene' && e.text.trim()) set.add(e.text.trim().toUpperCase().replace(/\s+-\s+[^-]*$/, ''))
    return Array.from(set).sort()
  }, [els])

  const suggest = (el: ScriptElement): string | null => {
    const t = el.text.toUpperCase()
    if (!t.trim()) return null
    if (el.type === 'character') return characters.find((c) => c.startsWith(t) && c !== t) ?? null
    if (el.type === 'scene') {
      const pre = SCENE_PREFIXES.find((p) => p.startsWith(t) && p !== t)
      if (pre) return pre
      const dash = t.lastIndexOf(' - ')
      if (dash > 0) {
        const part = t.slice(dash + 3)
        const time = TIMES.find((x) => x.startsWith(part) && x !== part)
        return time ? t.slice(0, dash + 3) + time : null
      }
      return headings.find((h) => h.startsWith(t) && h !== t) ?? null
    }
    return null
  }

  const setType = (id: string, type: ElementType, pos: number) => {
    remember({ id, pos })
    commit(els.map((e) => (e.id === id ? { ...e, type } : e)), { id, pos })
  }

  const onChange = (id: string, value: string, pos: number) => {
    const el = els.find((e) => e.id === id)
    if (!el) return
    remember({ id, pos }, true)
    // "(" at the start of an empty dialogue line makes it a parenthetical.
    const type: ElementType = el.type === 'dialogue' && el.text === '' && value === '(' ? 'parenthetical' : el.type
    commit(els.map((e) => (e.id === id ? { ...e, text: value, type } : e)))
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>, id: string) => {
    const i = els.findIndex((x) => x.id === id)
    if (i < 0) return
    const el = els[i]
    const ta = e.currentTarget
    const pos = ta.selectionStart
    const end = ta.selectionEnd
    const mod = e.metaKey || e.ctrlKey

    if (mod && !e.shiftKey && /^[1-7]$/.test(e.key)) {
      e.preventDefault()
      setType(id, ELEMENTS[Number(e.key) - 1].type, pos)
      return
    }
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      const from = e.shiftKey ? redoStack.current : undoStack.current
      const to = e.shiftKey ? undoStack.current : redoStack.current
      const snap = from.pop()
      if (!snap) return
      to.push({ elements: els, focus: { id, pos } })
      lastTyping.current = 0
      commit(snap.elements, snap.focus ?? undefined)
      return
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault()
      const snap = redoStack.current.pop()
      if (!snap) return
      undoStack.current.push({ elements: els, focus: { id, pos } })
      commit(snap.elements, snap.focus ?? undefined)
      return
    }
    if (!canEdit) return

    if (e.key === 'Enter' && !e.shiftKey && !mod) {
      e.preventDefault()
      const hint = pos === el.text.length ? suggest(el) : null
      if (hint && !hint.endsWith(' ')) {
        // Take the suggestion, then carry on as Enter does.
        const filled = { ...el, text: hint }
        remember({ id, pos })
        const nextEl: ScriptElement = { id: newElementId(), type: NEXT[el.type], text: '' }
        commit([...els.slice(0, i), filled, nextEl, ...els.slice(i + 1)], { id: nextEl.id, pos: 0 })
        return
      }
      if (hint) {
        remember({ id, pos })
        commit(els.map((x) => (x.id === id ? { ...x, text: hint } : x)), { id, pos: hint.length })
        return
      }
      remember({ id, pos })
      if (!el.text.trim() && el.type !== 'action') {
        commit(els.map((x) => (x.id === id ? { ...x, type: 'action', text: '' } : x)), { id, pos: 0 })
        return
      }
      if (pos === 0 && el.text) {
        const before: ScriptElement = { id: newElementId(), type: el.type, text: '' }
        commit([...els.slice(0, i), before, ...els.slice(i)], { id, pos: 0 })
        return
      }
      const kept = { ...el, text: el.text.slice(0, pos) }
      const nextEl: ScriptElement = { id: newElementId(), type: NEXT[el.type], text: el.text.slice(end) }
      commit([...els.slice(0, i), kept, nextEl, ...els.slice(i + 1)], { id: nextEl.id, pos: 0 })
      return
    }
    if (e.key === 'Tab' && !mod) {
      e.preventDefault()
      if (e.shiftKey) {
        const k = ELEMENTS.findIndex((x) => x.type === el.type)
        setType(id, ELEMENTS[(k + ELEMENTS.length - 1) % ELEMENTS.length].type, pos)
      } else {
        const hint = pos === el.text.length ? suggest(el) : null
        if (hint) {
          remember({ id, pos })
          commit(els.map((x) => (x.id === id ? { ...x, text: hint } : x)), { id, pos: hint.length })
        } else setType(id, TAB[el.type], pos)
      }
      return
    }
    if (e.key === 'Backspace' && pos === 0 && end === 0 && i > 0) {
      e.preventDefault()
      const prev = els[i - 1]
      remember({ id, pos })
      if (!el.text) {
        commit([...els.slice(0, i), ...els.slice(i + 1)], { id: prev.id, pos: prev.text.length })
      } else {
        const merged = { ...prev, text: prev.text + el.text }
        commit([...els.slice(0, i - 1), merged, ...els.slice(i + 1)], { id: prev.id, pos: prev.text.length })
      }
      return
    }
    if (e.key === 'Delete' && pos === el.text.length && end === pos && i < els.length - 1) {
      e.preventDefault()
      const next = els[i + 1]
      remember({ id, pos })
      commit([...els.slice(0, i), { ...el, text: el.text + next.text }, ...els.slice(i + 2)], { id, pos })
      return
    }
    if (e.key === 'ArrowUp' && pos === 0 && end === 0 && i > 0) {
      e.preventDefault()
      focusReq.current = { id: els[i - 1].id, pos: els[i - 1].text.length }
      setActive(els[i - 1].id)
      return
    }
    if (e.key === 'ArrowDown' && pos === el.text.length && end === pos && i < els.length - 1) {
      e.preventDefault()
      focusReq.current = { id: els[i + 1].id, pos: 0 }
      setActive(els[i + 1].id)
    }
  }

  // Stable callbacks for the lines, so typing in one re-renders only it.
  const handlers = React.useRef({ onChange, onKeyDown })
  React.useEffect(() => {
    handlers.current = { onChange, onKeyDown }
  })
  const lineChange = React.useCallback((id: string, v: string, p: number) => handlers.current.onChange(id, v, p), [])
  const lineKey = React.useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>, id: string) => handlers.current.onKeyDown(e, id), [])
  const lineFocus = React.useCallback((id: string) => setActive(id), [])
  const lineRegister = React.useCallback((id: string, ta: HTMLTextAreaElement | null) => {
    if (ta) refs.current.set(id, ta)
    else refs.current.delete(id)
  }, [])

  const activeEl = els.find((e) => e.id === active) ?? null
  const [navOpen, setNavOpen] = React.useState(true)
  const [tpOpen, setTpOpen] = React.useState(false)
  const importRef = React.useRef<HTMLInputElement>(null)
  const doc = (): ScreenplayDoc => ({ title_page: titlePage!, elements: els, revision, locked })

  const setRevisionMode = (next: ScreenplayDoc['revision']) => {
    setRevision(next)
    latest.current.revision = next
    scheduleSave()
  }
  const setLocking = (on: boolean) => {
    if (!on && !window.confirm('Unlock scene numbers? Scenes will be numbered 1, 2, 3… again.')) return
    remember(null)
    setLocked(on)
    latest.current.locked = on
    const next = on ? lockNumbers(els, true) : els.map((e) => (e.num ? { ...e, num: null } : e))
    setElements(next)
    latest.current.elements = next
    scheduleSave()
  }
  const clearMarks = () => {
    if (!window.confirm('Clear every revision mark (asterisk) in the screenplay?')) return
    remember(null)
    const next = els.map((e) => (e.rev ? { ...e, rev: null } : e))
    setElements(next)
    latest.current.elements = next
    scheduleSave()
  }
  const [syncOpen, setSyncOpen] = React.useState(false)
  // The scene the cursor is in, for "This scene".
  const currentScene = (() => {
    const at = active ? els.findIndex((e) => e.id === active) : -1
    for (let i = at; i >= 0; i--) if (els[i].type === 'scene') return i
    return null
  })()
  // ── writing tools ──
  const [findOpen, setFindOpen] = React.useState(false)
  const [view, setView] = React.useState<'page' | 'cards'>('page')
  const [reportsOpen, setReportsOpen] = React.useState(false)
  const [compareOpen, setCompareOpen] = React.useState(false)
  const [sidesOpen, setSidesOpen] = React.useState(false)
  const [sides, setSides] = React.useState<Set<string> | null>(null)
  const [highlight, setHighlight] = React.useState('')
  const [sceneQuery,setSceneQuery] = React.useState('')
  const [sceneScope,setSceneScope]=React.useState('all')
  const breakdown=React.useMemo(()=>sceneStats(els,pageOf),[els,pageOf])
  const matchingScenes = React.useMemo(()=>{
    const matches=sceneQuery.trim()?sceneMatches(els,scenes,sceneQuery):null
    if(sceneScope==='all')return matches
    return new Set([...scenes.keys()].filter(i=>{
      if(matches&&!matches.has(i))return false
      const stats=breakdown.get(i)
      return sceneScope==='silent'?!stats?.lines:sceneScope==='missing'?!els[i].synopsis?.trim():
        sceneScope==='long'?(stats?.end??0)-pageOf[i]>=2:!stats?.action
    }))
  },[els,scenes,sceneQuery,sceneScope,breakdown,pageOf])

  const [panelTab, setPanelTab] = React.useState<'scenes' | 'notes'>('scenes')
  const [noteFor, setNoteFor] = React.useState<string | null>(null)
  const lineNotes = React.useCallback((id: string) => {
    setNavOpen(true)
    setPanelTab('notes')
    setActive(id)
  }, [])
  React.useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setFindOpen(true)
      }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])
  React.useEffect(() => {
    const done = () => setSides(null)
    window.addEventListener('afterprint', done)
    return () => window.removeEventListener('afterprint', done)
  }, [])
  const goTo = (id: string, from = 0, to = from) => {
    setView('page')
    setActive(id)
    requestAnimationFrame(() => {
      const ta = refs.current.get(id)
      if (!ta) return
      ta.focus()
      ta.setSelectionRange(from, to)
      ta.scrollIntoView({ block: 'center' })
    })
  }
  const replaceWith = (next: ScriptElement[]) => {
    remember(null)
    commit(next)
  }
  const omitScene = () => {
    if (currentScene === null) return
    remember(null)
    commit(els.map((e, k) => (k === currentScene ? { ...e, omitted: !e.omitted } : e)))
  }
  const saveNote = (id: string, text: string) => {
    if (!text.trim()) return
    const note = { id: newElementId(), text: text.trim(), by: user?.name || user?.email || 'Someone', at: new Date().toISOString() }
    replaceWith(els.map((e) => (e.id === id ? { ...e, notes: [...(e.notes ?? []), note] } : e)))
  }
  const deleteNote = (id: string, noteId: string) =>
    replaceWith(els.map((e) => (e.id === id ? { ...e, notes: (e.notes ?? []).filter((n) => n.id !== noteId) } : e)))
  const characterNames = Array.from(new Set(els.filter((e) => e.type === 'character').map((e) => cueName(e.text)).filter(Boolean))).sort()
  const hidden = omittedBody(els)
  // Lines in the highlighted character's speeches.
  const lit = new Set<number>()
  if (highlight) {
    let on = false
    els.forEach((e, k) => {
      if (e.type === 'character') on = cueName(e.text) === highlight
      else if (e.type !== 'parenthetical' && e.type !== 'dialogue') on = false
      if (on) lit.add(k)
    })
  }
  const exportDoc = () => withoutOmitted(doc())
  const fileBase = (title || 'screenplay').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'screenplay'

  const restore = async (vid: string, label: string) => {
    if (!window.confirm(`Go back to “${label}”? The screenplay as it is now is saved as a draft first.`)) return
    if (saving === 'pending' || saving === 'saving') await flush()
    try {
      const res = await api.post<ScreenplayFull>(`/screenplays/${sid}/versions/${vid}/restore`, {})
      setElements(res.doc.elements)
      setTitlePage(res.doc.title_page)
      setRevision(res.doc.revision ?? null)
      setLocked(!!res.doc.locked)
      latest.current.revision = res.doc.revision ?? null
      latest.current.locked = !!res.doc.locked
      setRev(res.rev)
      latest.current.rev = res.rev
      base.current = {
        elements: res.doc.elements,
        meta: { title_page: res.doc.title_page, revision: res.doc.revision ?? null, locked: !!res.doc.locked },
        title: base.current.title,
      }
      undoStack.current = []
      redoStack.current = []
      void mutateVersions()
      setSaving('saved')
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't restore")
    }
  }

  if (!elements || !titlePage) {
    return <div className="absolute inset-0 bg-bg-primary p-6 text-sm text-text-tertiary">Loading…</div>
  }

  return (
    <div className="absolute inset-0 flex flex-col bg-bg-primary">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 print:hidden">
        <Link href={`/projects/${projectId}/scripts`} className="inline-flex items-center gap-1 text-sm text-text-secondary hover:text-text-primary">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <input
          value={title}
          readOnly={!canEdit}
          onChange={(e) => {
            setTitle(e.target.value)
            latest.current.title = e.target.value
            scheduleSave()
          }}
          className="min-w-0 max-w-[16rem] flex-1 rounded-md border border-transparent bg-transparent px-2 py-1 text-sm font-semibold text-text-primary outline-none hover:border-border focus:border-accent"
        />
        <span className="text-xs text-text-tertiary">
          {pages} page{pages === 1 ? '' : 's'} · {scenes.size} scene{scenes.size === 1 ? '' : 's'}
        </span>
        <Link
          href={`/projects/${projectId}/scripts/${sid}/breakdown`}
          className="text-xs text-accent hover:underline"
          title="Scene by scene: summaries, story days and notes"
        >
          Breakdown
        </Link>
        <PresenceBar people={people} />
        <SaveState
          state={saving}
          onReload={async () => {
            const fresh = await mutate()
            if (fresh) {
              setElements(fresh.doc.elements)
              setTitlePage(fresh.doc.title_page)
              setRevision(fresh.doc.revision ?? null)
              setLocked(!!fresh.doc.locked)
              setRev(fresh.rev)
              latest.current.rev = fresh.rev
              base.current = {
                elements: fresh.doc.elements,
                meta: { title_page: fresh.doc.title_page, revision: fresh.doc.revision ?? null, locked: !!fresh.doc.locked },
                title: fresh.title,
              }
              setSaving('idle')
            }
          }}
        />
        <div className="flex-1" />
        {canEdit && (
          <select
            value={activeEl?.type ?? ''}
            disabled={!activeEl}
            onChange={(e) => activeEl && setType(activeEl.id, e.target.value as ElementType, refs.current.get(activeEl.id)?.selectionStart ?? 0)}
            className="h-8 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary"
            title="Element (Tab to change, ⌘/Ctrl+1…7)"
          >
            {!activeEl && <option value="">Element</option>}
            {ELEMENTS.map((x) => (
              <option key={x.type} value={x.type}>{x.label} ({x.key})</option>
            ))}
          </select>
        )}
        {canEdit && (
          <Button
            variant="secondary"
            size="sm"
            onClick={toggleDual}
            disabled={!activeEl || !['character', 'parenthetical', 'dialogue'].includes(activeEl.type)}
            title="Dual dialogue: this speech and the one before it, side by side"
          >
            <Columns2 className="mr-1.5 h-3.5 w-3.5" /> Dual
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={toggleDark} title={dark ? 'Light paper' : 'Dark paper'} aria-label="Dark or light paper">
          {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </Button>
        {canEdit && (
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button variant="secondary" size="sm">
                <PenLine className="mr-1.5 h-3.5 w-3.5" />
                {revision?.on ? (
                  <>
                    <span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full" style={{ background: revHex(revision.color) }} />
                    {revision.color} revs
                  </>
                ) : (
                  'Revisions'
                )}
                <ChevronDown className="ml-1 h-3.5 w-3.5 opacity-60" />
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="end" sideOffset={6} className="z-50 w-72 space-y-3 rounded-xl border border-white/10 bg-[#1a1a1f] p-3 text-sm shadow-2xl">
                <label className="flex items-center gap-2 text-text-primary">
                  <input
                    type="checkbox"
                    className="accent-[var(--accent)]"
                    checked={!!revision?.on}
                    onChange={(e) =>
                      setRevisionMode({
                        on: e.target.checked,
                        color: revision?.color ?? 'Blue',
                        date: revision?.date ?? new Date().toLocaleDateString(undefined, { month: '2-digit', day: '2-digit', year: '2-digit' }),
                      })
                    }
                  />
                  Mark changes (revision mode)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {REV_COLORS.map((c) => (
                    <button
                      key={c.name}
                      type="button"
                      title={c.name}
                      onClick={() => setRevisionMode({ on: revision?.on ?? true, color: c.name, date: revision?.date })}
                      className={cn('h-6 w-6 rounded-full border border-black/30', revision?.color === c.name && 'ring-2 ring-accent ring-offset-2 ring-offset-[#1a1a1f]')}
                      style={{ background: c.hex }}
                    />
                  ))}
                </div>
                <label className="block text-xs text-text-secondary">
                  Revision date (printed in the page header)
                  <input
                    value={revision?.date ?? ''}
                    onChange={(e) => setRevisionMode({ on: revision?.on ?? false, color: revision?.color ?? 'Blue', date: e.target.value })}
                    className="mt-1 h-8 w-full rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary outline-none focus:border-accent"
                  />
                </label>
                <p className="text-[11px] text-text-tertiary">
                  Changed lines get an asterisk in the margin, in the colour they were changed in. Save a draft before each new colour.
                </p>
                <button type="button" onClick={clearMarks} className="text-xs text-accent hover:underline">Clear all marks</button>
                <div className="border-t border-white/10 pt-3">
                  <label className="flex items-center gap-2 text-text-primary">
                    <input type="checkbox" className="accent-[var(--accent)]" checked={locked} onChange={(e) => setLocking(e.target.checked)} />
                    <Hash className="h-3.5 w-3.5 text-text-tertiary" /> Lock scene numbers
                  </label>
                  <p className="mt-1 text-[11px] text-text-tertiary">New scenes become 12A, 12B… and existing numbers never change.</p>
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
        <Button variant="secondary" size="sm" onClick={() => setView((v) => (v === 'cards' ? 'page' : 'cards'))} title="Index cards: a card per scene; drag to move scenes">
          <LayoutGrid className="mr-1.5 h-3.5 w-3.5" /> {view === 'cards' ? 'Pages' : 'Cards'}
        </Button>
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button variant="secondary" size="sm">
              <Wrench className="mr-1.5 h-3.5 w-3.5" /> Tools <ChevronDown className="ml-1 h-3.5 w-3.5 opacity-60" />
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="end" sideOffset={6} className="z-50 w-64 rounded-xl border border-white/10 bg-[#1a1a1f] p-1.5 shadow-2xl">
              <MenuBtn onClick={() => setFindOpen(true)}><Search className="h-4 w-4 text-text-tertiary" /> Find &amp; replace (⌘F)</MenuBtn>
              <MenuBtn onClick={() => setReportsOpen(true)}><ListTree className="h-4 w-4 text-text-tertiary" /> Reports</MenuBtn>
              <MenuBtn onClick={() => setCompareOpen(true)}><History className="h-4 w-4 text-text-tertiary" /> Compare drafts</MenuBtn>
              <MenuBtn onClick={() => setSidesOpen(true)}><Printer className="h-4 w-4 text-text-tertiary" /> Print sides…</MenuBtn>
              <MenuBtn onClick={() => { setNavOpen(true); setPanelTab('notes') }}><MessageSquare className="h-4 w-4 text-text-tertiary" /> Notes</MenuBtn>
              {canEdit && (
                <>
                  <div className="my-1 border-t border-white/10" />
                  <MenuBtn onClick={() => activeEl && setNoteFor(activeEl.id)}>
                    <MessageSquare className="h-4 w-4 text-text-tertiary" /> {activeEl ? 'Note on this line' : 'Note on a line (click one first)'}
                  </MenuBtn>
                  <MenuBtn onClick={omitScene}>
                    <X className="h-4 w-4 text-text-tertiary" />
                    {currentScene === null ? 'Omit scene (click in one first)' : els[currentScene]?.omitted ? 'Restore this scene' : 'Omit this scene'}
                  </MenuBtn>
                </>
              )}
              <div className="my-1 border-t border-white/10" />
              <div className="flex items-center gap-2 px-2.5 py-2 text-sm text-text-primary">
                <Highlighter className="h-4 w-4 text-text-tertiary" />
                <select value={highlight} onChange={(e) => setHighlight(e.target.value)} className="min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-1.5 py-1 text-xs">
                  <option value="">Highlight a character…</option>
                  {characterNames.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <Button variant="secondary" size="sm" onClick={() => setNavOpen((v) => !v)} className="hidden lg:inline-flex">
          <ListTree className="mr-1.5 h-3.5 w-3.5" /> Scenes
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setTpOpen(true)}>Title page</Button>
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button variant="secondary" size="sm">
              <History className="mr-1.5 h-3.5 w-3.5" /> Drafts <ChevronDown className="ml-1 h-3.5 w-3.5 opacity-60" />
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="end" sideOffset={6} className="z-50 max-h-[70vh] w-80 overflow-y-auto rounded-xl border border-white/10 bg-[#1a1a1f] p-1.5 shadow-2xl">
              {canEdit && (
                <DraftForm
                  onSave={async (label) => {
                    if (saving === 'pending' || saving === 'saving') await flush()
                    await api.post(`/screenplays/${sid}/versions`, { label })
                    void mutateVersions()
                  }}
                />
              )}
              {(versions ?? []).map((v) => (
                <div key={v.id} className="flex items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-white/5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-text-primary">{v.label}</span>
                    <span className="block text-[11px] text-text-tertiary">
                      {v.pages} pages{v.created_at && ` · ${new Date(v.created_at).toLocaleString()}`}
                    </span>
                  </span>
                  {canEdit && (
                    <button type="button" onClick={() => restore(v.id, v.label)} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                      <RotateCcw className="h-3 w-3" /> Restore
                    </button>
                  )}
                </div>
              ))}
              {(versions ?? []).length === 0 && <p className="px-2.5 py-2 text-xs text-text-tertiary">No saved drafts yet.</p>}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button variant="secondary" size="sm">
              <Download className="mr-1.5 h-3.5 w-3.5" /> Export <ChevronDown className="ml-1 h-3.5 w-3.5 opacity-60" />
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="end" sideOffset={6} className="z-50 w-60 rounded-xl border border-white/10 bg-[#1a1a1f] p-1.5 shadow-2xl">
              <MenuBtn onClick={() => window.print()}><Printer className="h-4 w-4 text-text-tertiary" /> PDF (print)</MenuBtn>
              <MenuBtn onClick={() => downloadText(toFountain(exportDoc()), `${fileBase}.fountain`, 'text/plain')}>
                <Download className="h-4 w-4 text-text-tertiary" /> Fountain (.fountain)
              </MenuBtn>
              <MenuBtn onClick={() => downloadText(toFdx(exportDoc()), `${fileBase}.fdx`, 'application/xml')}>
                <Download className="h-4 w-4 text-text-tertiary" /> Final Draft (.fdx)
              </MenuBtn>
              <MenuBtn onClick={() => setSyncOpen(true)}>
                <Download className="h-4 w-4 text-text-tertiary" /> Avid ScriptSync (.txt)…
              </MenuBtn>
              {canEdit && (
                <>
                  <div className="my-1 border-t border-white/10" />
                  <MenuBtn onClick={() => importRef.current?.click()}>
                    <Upload className="h-4 w-4 text-text-tertiary" /> Replace with a file…
                  </MenuBtn>
                </>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <ScriptSyncDialog
          open={syncOpen}
          onOpenChange={setSyncOpen}
          doc={syncOpen && titlePage ? exportDoc() : null}
          title={title || 'Script'}
          current={currentScene}
        />
        <input
          ref={importRef}
          type="file"
          accept=".fountain,.spmd,.txt,.fdx,.pdf"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            if (!window.confirm(`Replace this screenplay with “${f.name}”? Save a draft first if you want to keep this version.`)) return
            try {
              const d = await readScreenplayFile(projectId, f, (label, fraction) => setImportNote(label ? { label, fraction: fraction ?? null } : null), withClaude && ai?.enabled ? 'claude' : 'auto')
              remember(null)
              setTitlePage(d.title_page)
              latest.current.titlePage = d.title_page
              setLocked(!!d.locked)
              latest.current.locked = !!d.locked
              commit(d.elements)
            } catch (err) {
              setImportNote(null)
              setError(err instanceof ApiError ? err.detail : err instanceof Error && err.message.startsWith('OCR') ? err.message : "Couldn't read that file.")
            }
          }}
        />
      </div>
      {findOpen && (
        <FindBar
          elements={els}
          canEdit={canEdit}
          onClose={() => setFindOpen(false)}
          onGo={(m) => goTo(m.id, m.from, m.to)}
          onReplace={replaceWith}
        />
      )}
      {importNote && <ProgressLine className="px-4 py-2 print:hidden" label={importNote.label} fraction={importNote.fraction} />}
      {error && <p className="px-4 py-2 text-sm text-status-error print:hidden">{error}</p>}

      <div className="flex min-h-0 flex-1 print:hidden">
        {navOpen && (
          <nav className="hidden w-64 shrink-0 overflow-y-auto border-r border-border py-2 lg:block">
            <div className="mb-1 flex gap-1 px-3">
              {(['scenes', 'notes'] as const).map((t) => (
                <button key={t} type="button" onClick={() => setPanelTab(t)} className={cn('rounded px-2 py-0.5 text-[11px] uppercase tracking-wider', panelTab === t ? 'bg-white/10 text-text-primary' : 'text-text-tertiary hover:bg-white/5')}>
                  {t === 'notes' ? `Notes (${els.reduce((n, e) => n + (e.notes?.length ?? 0), 0)})` : 'Scenes'}
                </button>
              ))}
            </div>
            {panelTab === 'notes' && (
              <div className="space-y-2 px-3 py-1">
                {els.every((e) => !e.notes?.length) && <p className="text-xs text-text-tertiary">No notes yet. Tools › Note on this line.</p>}
                {els.flatMap((e) =>
                  (e.notes ?? []).map((n) => (
                    <div key={n.id} className="rounded-lg border border-amber-400/20 bg-amber-400/5 p-2 text-xs">
                      <button type="button" onClick={() => goTo(e.id)} className="block w-full truncate text-left font-mono text-[11px] text-text-tertiary hover:text-text-primary">
                        {shown(e) || e.type}
                      </button>
                      <p className="mt-1 whitespace-pre-wrap text-text-primary">{n.text}</p>
                      <p className="mt-1 flex items-center gap-2 text-[10px] text-text-tertiary">
                        {n.by} · {new Date(n.at).toLocaleDateString()}
                        {canEdit && (
                          <button type="button" onClick={() => deleteNote(e.id, n.id)} className="ml-auto text-text-tertiary hover:text-status-error">Resolve</button>
                        )}
                      </p>
                    </div>
                  )),
                )}
              </div>
            )}
            {panelTab === 'scenes' && <>
              <div className="sticky top-0 z-10 space-y-2 bg-bg-primary px-3 py-2">
                <select aria-label="Scene breakdown" className="mb-1 w-full rounded-md border border-border bg-bg-secondary px-2 py-1 text-xs" value={sceneScope} onChange={e=>setSceneScope(e.target.value)}>
                  <option value="all">All scenes</option><option value="missing">Missing synopsis</option>
                  <option value="silent">No dialogue</option><option value="noaction">No action blocks</option>
                  <option value="long">Spans 3+ pages</option>
                </select>
                <input type="search" aria-label="Find scenes"  placeholder="Scene, character or dialogue" value={sceneQuery}
                  className="w-full rounded-md border border-border bg-bg-secondary px-2 py-1.5 text-xs text-text-primary"
                  onChange={e=>setSceneQuery(e.target.value)} onKeyDown={e=>{
                    if(e.key==='Escape'){e.stopPropagation();setSceneQuery('')}
                    if(e.key==='Enter'){
                      e.preventDefault()
                      const first=(matchingScenes??scenes).keys().next().value
                      if(first!==undefined)goTo(els[first].id)
                    }
                  }}/>
                <div className="flex justify-between text-xs text-text-secondary">
                  <span>{matchingScenes ? matchingScenes.size+' of ' : ''}{scenes.size} scenes</span>
                  {(sceneQuery||sceneScope!=='all') && <button type="button" className="text-accent" onClick={()=>{setSceneQuery('');setSceneScope('all')}}>Clear</button>}
                </div>
              </div>
              {els.map((e,i)=>e.type==='scene' && (!matchingScenes||matchingScenes.has(i)) ? (
                <button key={e.id} type="button" onClick={()=>goTo(e.id)}
                  aria-current={currentScene===i?'location':undefined}
                  className={cn('flex w-full items-baseline gap-2 border-l-2 px-3 py-2 text-left text-xs hover:bg-white/5',
                    currentScene===i?'border-accent bg-accent-muted':'border-transparent')}>
                  <span className="min-w-6 shrink-0 text-right font-mono text-text-secondary">{scenes.get(i)}</span>
                  <span className="min-w-0 flex-1 text-text-primary">
                    <span className="line-clamp-2">{shown(e)||'Untitled scene'}</span>
                    <span className="mt-1 block text-[11px] text-text-secondary">Dialogue {breakdown.get(i)?.lines} · Action {breakdown.get(i)?.action}</span>
                    {e.synopsis && <span className="mt-1 line-clamp-2 text-text-secondary">{e.synopsis}</span>}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-text-tertiary">p{pageOf[i]}{breakdown.get(i)?.end!==pageOf[i]?'–'+breakdown.get(i)?.end:''}</span>
                </button>
              ) : null)}
            </>}
          </nav>
        )}
        <div className={cn('min-h-0 flex-1 overflow-y-auto px-2 py-6 sm:px-6', dark ? 'bg-[#0e0e10]' : 'bg-[#2a2a2e]')}>
          {view === 'cards' && (
            <SceneCards
              elements={els}
              locked={locked}
              pageOf={pageOf}
              canEdit={canEdit}
              onChange={replaceWith}
              onOpen={(id) => goTo(id)}
            />
          )}
          <div
            className={cn(
              view === 'cards' && 'hidden',
              'mx-auto w-full max-w-[816px] rounded-sm pb-24 pt-16 shadow-2xl',
              dark ? 'bg-[#1b1b1f] text-[#e6e4df] ring-1 ring-white/5' : 'bg-[#fbfaf7] text-[#111]',
            )}
            style={{ fontFamily: '"Courier Prime", "Courier New", Courier, monospace' }}
          >
            <div className="relative mx-auto w-[calc(100%-2rem)] max-w-[6in] text-[13px] leading-[1.2] sm:text-[16px] sm:leading-[1]">
              {groups.map((g) => {
                const line = (i: number, side?: 'left' | 'right', firstInGroup = false) => {
                  const el = els[i]
                  if (hidden.has(i)) return null
                  return (
                    <Line
                      key={el.id}
                      el={el}
                      first={i === 0 || (!!side && firstInGroup)}
                      prevType={i > 0 && !(side && firstInGroup) ? els[i - 1].type : null}
                      pageBreak={!side || (side === 'left' && firstInGroup) ? (i > 0 && pageOf[i] !== pageOf[i - 1] ? pageOf[i] : null) : null}
                      sceneNo={scenes.get(i) ?? null}
                      dark={dark}
                      hint={active === el.id ? suggest(el) : null}
                      readOnly={!canEdit}
                      dual={side ? DUAL_LAYOUT[el.type] ?? null : null}
                      lit={lit.has(i)}
                      onNotes={lineNotes}
                      register={lineRegister}
                      onFocus={lineFocus}
                      onChange={lineChange}
                      onKeyDown={lineKey}
                    />
                  )
                }
                if (g.kind === 'one') {
                  const el = els[g.i]
                  if (el.type === 'scene' && el.omitted) {
                    const n = els.slice(g.i + 1).findIndex((e) => e.type === 'scene')
                    const count = n < 0 ? els.length - g.i - 1 : n
                    return (
                      <React.Fragment key={el.id}>
                        {line(g.i)}
                        <p className="mt-1 select-none text-[11px] italic opacity-50">
                          OMITTED{count ? ` (${count} line${count === 1 ? '' : 's'} kept, not printed)` : ''}
                          {canEdit && (
                            <button type="button" className="ml-2 not-italic underline" onClick={() => { setActive(el.id); remember(null); commit(els.map((e) => (e.id === el.id ? { ...e, omitted: false } : e))) }}>
                              Restore
                            </button>
                          )}
                        </p>
                      </React.Fragment>
                    )
                  }
                  return line(g.i)
                }
                return (
                  <div key={`dual-${els[g.left[0]].id}`} className="mt-[1em] grid grid-cols-2 gap-[4%]" title="Dual dialogue">
                    <div>{g.left.map((i, k) => line(i, 'left', k === 0))}</div>
                    <div>{g.right.map((i, k) => line(i, 'right', k === 0))}</div>
                  </div>
                )
              })}
            </div>
          </div>
          <p className="mx-auto mt-3 max-w-[816px] text-center text-[11px] text-text-tertiary">
            Enter: next element · Tab: change element · ⌘/Ctrl+1–7: pick one · Shift+Enter: new line · ⌘/Ctrl+Z: undo
          </p>
        </div>
      </div>

      {(() => {
        // What prints: omitted scenes as OMITTED with their numbers; with
        // sides chosen, only those scenes (on their own pages and numbers).
        const printed = withoutOmitted(doc()).elements
        const numberOf = new Map<string, string>()
        els.forEach((e, k) => {
          if (e.type === 'scene') numberOf.set(e.id, scenes.get(k) ?? '')
        })
        let keep = printed
        if (sides) {
          let on = false
          keep = printed.filter((e) => {
            if (e.type === 'scene') on = sides.has(e.id)
            return on
          })
        }
        const pageMap = paginate(printed).pageOf
        const pageOfKept = keep.map((e) => pageMap[printed.indexOf(e)])
        const sceneMap = new Map<number, string>()
        keep.forEach((e, k) => {
          if (e.type === 'scene') sceneMap.set(k, numberOf.get(e.id) ?? '')
        })
        return <PrintView titlePage={titlePage} elements={keep} pageOf={pageOfKept} scenes={sceneMap} revision={revision} noTitle={!!sides} />
      })()}
      <ReportsDialog open={reportsOpen} onOpenChange={setReportsOpen} doc={reportsOpen ? doc() : null} title={fileBase} />
      <CompareDialog open={compareOpen} onOpenChange={setCompareOpen} sid={sid} projectId={projectId} versions={versions ?? []} current={els} />
      <ScenesDialog
        open={sidesOpen}
        onOpenChange={setSidesOpen}
        doc={sidesOpen ? doc() : null}
        current={currentScene}
        allowAll={false}
        title="Print sides"
        description="Just the scenes you tick, on their script pages and with their numbers, for the day's work."
        action="Print"
        onAction={(pick) => {
          if (!pick) return
          setSides(new Set(Array.from(pick).map((k) => els[k].id)))
          setTimeout(() => window.print(), 150)
        }}
      />
      {noteFor && (
        <NoteDialog
          line={shown(els.find((e) => e.id === noteFor) ?? { type: 'action', text: '' })}
          onClose={() => setNoteFor(null)}
          onSave={(text) => {
            saveNote(noteFor, text)
            setNoteFor(null)
          }}
        />
      )}

      {tpOpen && (
        <TitlePageDialog
          value={titlePage}
          readOnly={!canEdit}
          onClose={() => setTpOpen(false)}
          onSave={(tp) => {
            setTitlePage(tp)
            latest.current.titlePage = tp
            scheduleSave()
            setTpOpen(false)
          }}
        />
      )}
    </div>
  )
}

/** One element: an auto-growing text field laid out as it prints. */
const Line = React.memo(function Line({
  el,
  first,
  prevType,
  pageBreak,
  sceneNo,
  dark,
  hint,
  readOnly,
  dual,
  lit,
  onNotes,
  register,
  onFocus,
  onChange,
  onKeyDown,
}: {
  el: ScriptElement
  first: boolean
  prevType: ElementType | null
  pageBreak: number | null
  sceneNo: string | null
  dark: boolean
  hint: string | null
  readOnly: boolean
  /** Its place inside a dual dialogue column. */
  dual?: { ml: string; w: string } | null
  /** Part of the highlighted character's speech. */
  lit?: boolean
  onNotes?: (id: string) => void
  register: (id: string, ta: HTMLTextAreaElement | null) => void
  onFocus: (id: string) => void
  onChange: (id: string, v: string, pos: number) => void
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>, id: string) => void
}) {
  const ref = React.useRef<HTMLTextAreaElement | null>(null)
  React.useLayoutEffect(() => {
    const ta = ref.current
    if (!ta) return
    ta.style.height = '0px'
    ta.style.height = `${ta.scrollHeight}px`
  }, [el.text, el.type])
  const lay = dual ? { ...LAYOUT[el.type], ...dual } : LAYOUT[el.type]
  const tight = (el.type === 'parenthetical' || el.type === 'dialogue') && (prevType === 'character' || prevType === 'parenthetical' || prevType === 'dialogue')
  const gap = first || tight ? '0' : el.type === 'scene' ? '2em' : '1em'
  return (
    <>
      {pageBreak && (
        <div className={cn('relative -mx-4 my-4 border-t border-dashed sm:-mx-[1.5in]', dark ? 'border-white/15' : 'border-black/20')}>
          <span className={cn('absolute -top-2.5 right-4 px-1 text-[11px] sm:right-[1in]', dark ? 'bg-[#1b1b1f] text-white/35' : 'bg-[#fbfaf7] text-black/40')}>{pageBreak}.</span>
        </div>
      )}
      <div className="relative" style={{ marginTop: gap }} data-collab-row={el.id}>
        {sceneNo !== null && (
          <span className={cn('absolute -left-14 top-0 hidden w-10 select-none text-right sm:block', dark ? 'text-white/40' : 'text-black/50')}>{sceneNo}</span>
        )}
        <textarea
          ref={(ta) => {
            ref.current = ta
            register(el.id, ta)
          }}
          value={el.text}
          readOnly={readOnly}
          rows={1}
          spellCheck
          placeholder={PLACEHOLDER[el.type]}
          onFocus={() => onFocus(el.id)}
          onChange={(e) => onChange(el.id, e.target.value, e.target.selectionStart)}
          onKeyDown={(e) => onKeyDown(e, el.id)}
          className={cn(
            'block resize-none overflow-hidden border-0 bg-transparent p-0 outline-none',
            dark ? 'placeholder:text-white/20 focus:bg-white/[0.04]' : 'placeholder:text-black/20 focus:bg-black/[0.03]',
            UPPER.has(el.type) && 'uppercase',
            el.type === 'scene' && 'font-bold',
            el.type === 'scene' && el.omitted && 'line-through opacity-60',
            lit && (dark ? 'bg-amber-300/15' : 'bg-amber-200/70'),
          )}
          style={{
            marginLeft: lay.ml,
            width: lay.w,
            textAlign: lay.align ?? 'left',
            font: 'inherit',
            lineHeight: 'inherit',
            color: 'inherit',
          }}
        />
        {!!el.notes?.length && (
          <button
            type="button"
            onClick={() => onNotes?.(el.id)}
            className="absolute -right-12 top-0 hidden rounded bg-amber-400/90 px-1 text-[10px] font-bold leading-4 text-black sm:block"
            title={el.notes.map((n) => `${n.by}: ${n.text}`).join('\n')}
            aria-label={`${el.notes.length} note${el.notes.length === 1 ? '' : 's'}`}
          >
            {el.notes.length}
          </button>
        )}
        {el.rev && (
          <span
            className="absolute -right-6 top-0 hidden select-none font-bold sm:block"
            style={{ color: el.rev === 'White' ? (dark ? '#e6e4df' : '#111') : revHex(el.rev), textShadow: dark ? 'none' : '0 0 1px rgba(0,0,0,.6)' }}
            title={`Changed in the ${el.rev} revision`}
          >
            *
          </span>
        )}
        {hint && (
          <span className={cn('pointer-events-none absolute right-0 top-0 rounded px-1 text-[11px]', dark ? 'bg-white/10 text-white/50' : 'bg-black/5 text-black/45')}>
            ↵ {hint.trim()}
          </span>
        )}
      </div>
    </>
  )
})

/** What prints: title page, then pages with numbers and scene numbers. */
function PrintView({
  titlePage,
  elements,
  pageOf,
  scenes,
  revision,
  noTitle,
}: {
  titlePage: TitlePage
  elements: ScriptElement[]
  pageOf: number[]
  scenes: Map<number, string>
  revision: ScreenplayDoc['revision']
  /** Sides: no title page. */
  noTitle?: boolean
}) {
  const pages: { n: number; items: { el: ScriptElement; i: number }[] }[] = []
  elements.forEach((el, i) => {
    const n = pageOf[i]
    if (!pages.length || pages[pages.length - 1].n !== n) pages.push({ n, items: [] })
    pages[pages.length - 1].items.push({ el, i })
  })
  const page = 'relative h-[11in] w-[8.5in] overflow-hidden bg-white text-black [break-after:page]'
  return (
    <div className="hidden print:block" style={{ fontFamily: '"Courier Prime", "Courier New", Courier, monospace', fontSize: '12pt', lineHeight: 1 }}>
      <style>{'@page { size: letter; margin: 0 } @media print { html, body { background: white !important } }'}</style>
      {!noTitle && (
      <div className={page}>
        <div className="absolute left-[1.5in] right-[1in] top-[3.5in] text-center">
          <div className="font-bold uppercase underline">{titlePage.title}</div>
          <div className="mt-[2em]">{titlePage.credit}</div>
          <div className="mt-[1em]">{titlePage.author}</div>
          {titlePage.source && <div className="mt-[2em] whitespace-pre-line">{titlePage.source}</div>}
        </div>
        <div className="absolute bottom-[1in] left-[1.5in] whitespace-pre-line">{titlePage.contact}</div>
        <div className="absolute bottom-[1in] right-[1in] whitespace-pre-line text-right">{titlePage.draft}</div>
      </div>
      )}
      {pages.map((p) => (
        <div key={p.n} className={page}>
          {(() => {
            const marked = p.items.find(({ el }) => el.rev)?.el.rev
            const label = marked ? `${marked} Rev. ${revision?.color === marked && revision?.date ? revision.date : ''}`.trim() : ''
            return (
              <div className="absolute right-[1in] top-[0.5in] flex gap-[0.4in]">
                {label && <span>({label})</span>}
                {p.n > 1 && <span>{p.n}.</span>}
              </div>
            )
          })()}
          <div className="absolute left-[1.5in] top-[1in] w-[6in]">
            {(() => {
              // Dual dialogue prints side by side, as in the editor.
              const pairOf = new Map<number, { left: number[]; right: number[] }>()
              for (const g of layoutGroups(elements)) if (g.kind === 'dual') pairOf.set(g.left[0], g)
              const inPair = new Set<number>()
              for (const g of pairOf.values()) [...g.left, ...g.right].forEach((x) => inPair.add(x))
              const onPage = new Set(p.items.map((x) => x.i))
              const block = (el: ScriptElement, i: number, prev: ElementType | null, first: boolean, dual?: { ml: string; w: string }) => {
                const lay = dual ? { ...LAYOUT[el.type], ...dual } : LAYOUT[el.type]
                const tight = (el.type === 'parenthetical' || el.type === 'dialogue') && (prev === 'character' || prev === 'parenthetical' || prev === 'dialogue')
                return (
                  <div
                    key={el.id}
                    className={cn('relative whitespace-pre-wrap', el.type === 'scene' && 'font-bold')}
                    style={{ marginLeft: lay.ml, width: lay.w, textAlign: lay.align ?? 'left', marginTop: first || tight ? 0 : el.type === 'scene' ? '2em' : '1em' }}
                  >
                    {scenes.has(i) && <span className="absolute -left-[0.75in]">{scenes.get(i)}</span>}
                    {shown(el) || ' '}
                    {scenes.has(i) && <span className="absolute -right-[0.6in]">{scenes.get(i)}</span>}
                    {el.rev && <span className="absolute -right-[0.9in]">*</span>}
                  </div>
                )
              }
              return p.items.map(({ el, i }, k) => {
                const prev = k > 0 ? p.items[k - 1].el.type : null
                const pair = pairOf.get(i)
                if (pair) {
                  const col = (ids: number[]) =>
                    ids.filter((x) => onPage.has(x) || pair.right.includes(x)).map((x, n) => block(elements[x], x, n > 0 ? elements[x - 1].type : null, n === 0, DUAL_LAYOUT[elements[x].type]))
                  return (
                    <div key={`dual-${el.id}`} className="grid grid-cols-2 gap-[4%]" style={{ marginTop: k === 0 ? 0 : '1em' }}>
                      <div>{col(pair.left)}</div>
                      <div>{col(pair.right)}</div>
                    </div>
                  )
                }
                if (inPair.has(i)) return null
                return block(el, i, prev, k === 0)
              })
            })()}
          </div>
        </div>
      ))}
    </div>
  )
}

function TitlePageDialog({ value, readOnly, onClose, onSave }: { value: TitlePage; readOnly: boolean; onClose: () => void; onSave: (tp: TitlePage) => void }) {
  const [tp, setTp] = React.useState(value)
  const field = (k: keyof TitlePage, label: string, multi = false) => (
    <label className="block text-xs text-text-secondary">
      {label}
      {multi ? (
        <textarea value={tp[k]} readOnly={readOnly} rows={3} onChange={(e) => setTp({ ...tp, [k]: e.target.value })} className="mt-1 w-full rounded-md border border-border bg-bg-tertiary px-2 py-1.5 text-sm text-text-primary outline-none focus:border-accent" />
      ) : (
        <input value={tp[k]} readOnly={readOnly} onChange={(e) => setTp({ ...tp, [k]: e.target.value })} className="mt-1 w-full rounded-md border border-border bg-bg-tertiary px-2 py-1.5 text-sm text-text-primary outline-none focus:border-accent" />
      )}
    </label>
  )
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 w-[min(520px,94vw)] -translate-x-1/2 -translate-y-1/2 space-y-3 rounded-2xl border border-white/10 bg-[#141418] p-5 shadow-2xl">
          <div className="flex items-center">
            <Dialog.Title className="flex-1 text-base font-semibold text-text-primary">Title page</Dialog.Title>
            <Dialog.Close className="rounded-md p-1 text-text-tertiary hover:bg-white/10" aria-label="Close"><X className="h-4 w-4" /></Dialog.Close>
          </div>
          {field('title', 'Title')}
          {field('credit', 'Credit (e.g. Written by)')}
          {field('author', 'Author(s)')}
          {field('source', 'Based on (optional)', true)}
          {field('contact', 'Contact', true)}
          {field('draft', 'Draft and date')}
          {!readOnly && (
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" size="sm" onClick={onClose}>Cancel</Button>
              <Button size="sm" onClick={() => onSave(tp)}>Save</Button>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function DraftForm({ onSave }: { onSave: (label: string) => Promise<void> }) {
  const [label, setLabel] = React.useState('')
  return (
    <form
      className="mb-1 flex gap-1.5 border-b border-white/10 p-1.5 pb-2.5"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!label.trim()) return
        await onSave(label.trim())
        setLabel('')
      }}
    >
      <input
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        placeholder="Save draft as, e.g. Blue revisions"
        className="h-8 min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary outline-none focus:border-accent"
      />
      <Button type="submit" size="sm" disabled={!label.trim()}>Save</Button>
    </form>
  )
}

function MenuBtn({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-text-primary hover:bg-white/5">
      {children}
    </button>
  )
}

function SaveState({ state, onReload }: { state: string; onReload: () => void }) {
  if (state === 'conflict')
    return (
      <span className="text-xs text-amber-300">
        Someone else saved meanwhile. <button type="button" onClick={onReload} className="underline">Load theirs</button>
      </span>
    )
  const text = { pending: 'Unsaved…', saving: 'Saving…', saved: 'Saved', error: 'Not saved' }[state]
  return text ? <span className={cn('text-xs', state === 'error' ? 'text-status-error' : 'text-text-tertiary')}>{text}</span> : null
}

function NoteDialog({ line, onClose, onSave }: { line: string; onClose: () => void; onSave: (text: string) => void }) {
  const [text, setText] = React.useState('')
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(28rem,94vw)] -translate-x-1/2 -translate-y-1/2 space-y-3 rounded-2xl border border-white/10 bg-[#141418] p-5 shadow-2xl">
          <Dialog.Title className="text-base font-semibold text-text-primary">Note</Dialog.Title>
          <Dialog.Description className="truncate font-mono text-xs text-text-tertiary">{line || 'This line'}</Dialog.Description>
          <textarea
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) onSave(text)
            }}
            rows={4}
            placeholder="A note for the writers (not printed)"
            className="w-full rounded-md border border-border bg-bg-tertiary px-2 py-1.5 text-sm text-text-primary outline-none focus:border-accent"
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>Cancel</Button>
            <Button size="sm" disabled={!text.trim()} onClick={() => onSave(text)}>Add note</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
