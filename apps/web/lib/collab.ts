'use client'

/**
 * Live trackers (fork): who's on this tracker page now, which field each is
 * in, and fetching again when someone saves a change. See routers/collab.py.
 *
 * Rows carry `data-collab-row="<row key>"`; a field is known by its row and
 * its place among the row's fields, so no field needs wiring of its own.
 */
import * as React from 'react'
import { api } from '@/lib/api'
import { getAccessToken } from '@/lib/auth'
import { linkFetch, linkSession } from '@/lib/tracker-links'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'
const FIELDS = 'input:not([type=hidden]),textarea,select'

export type CollabKind = 'vfx' | 'music' | 'continuity' | 'titles' | 'script'

export interface CollabPerson {
  client: string
  /** The person behind the tab: the same for each of their tabs. */
  who?: string
  name: string
  color: string
  focus: string | null
  /** On the page now (it's in front and they've done something lately). */
  active?: boolean
  guest: boolean
  can_edit: boolean
  /** The project's owner (shown even when away). */
  owner?: boolean
  /** Not on the page at all (the owner, when away). */
  away?: boolean
  /** How many tabs they have open here. */
  tabs?: number
}

type Owner = { who: string; name: string; color: string }
type PresenceReply = { people?: CollabPerson[]; you?: string; room?: string; owner?: Owner | null }

/** Idle after this long without a key, click or scroll. */
const IDLE_MS = 2 * 60 * 1000

/** One badge per person, however many tabs they have open: active if any
 *  tab is, in the cell their active tab is in. You aren't shown at all.
 *  The owner is always shown, greyed when away. */
export function groupPeople(list: CollabPerson[], me: { client: string; you: string | null }, owner?: Owner | null): CollabPerson[] {
  const byWho = new Map<string, CollabPerson>()
  for (const p of list) {
    const who = p.who ?? `c:${p.client}`
    if (p.client === me.client || (me.you && who === me.you)) continue
    const active = p.active !== false
    const prev = byWho.get(who)
    if (!prev) {
      byWho.set(who, { ...p, who, active, tabs: 1 })
      continue
    }
    const takeFocus = active && !(prev.active && prev.focus)
    byWho.set(who, {
      ...prev,
      active: prev.active || active,
      focus: takeFocus ? p.focus ?? prev.focus : prev.focus ?? (active ? p.focus : null),
      can_edit: prev.can_edit || p.can_edit,
      tabs: (prev.tabs ?? 1) + 1,
    })
  }
  const out = Array.from(byWho.values())
  if (owner && owner.who !== me.you) {
    const o = byWho.get(owner.who)
    if (o) o.owner = true
    else out.unshift({ client: `owner:${owner.who}`, who: owner.who, name: owner.name, color: owner.color, focus: null, active: false, away: true, guest: false, can_edit: true, owner: true })
  }
  // The owner first, then those here now, then idle.
  return out.sort((a, b) => Number(!!b.owner) - Number(!!a.owner) || Number(b.active !== false) - Number(a.active !== false))
}

function newClientId() {
  const a = new Uint8Array(12)
  crypto.getRandomValues(a)
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** "<row>:<column>" when the cell names its column (the same on every
 *  layout of the tracker), else "<row>:#<n>" by the field's place in the row. */
function focusKey(el: Element | null): string | null {
  const row = el?.closest('[data-collab-row]')
  if (!row || !el || !el.matches(FIELDS)) return null
  const col = el.closest('[data-collab-col]')
  if (col && row.contains(col)) return `${row.getAttribute('data-collab-row')}:${col.getAttribute('data-collab-col')}`
  const i = Array.from(row.querySelectorAll(FIELDS)).indexOf(el)
  return i < 0 ? null : `${row.getAttribute('data-collab-row')}:#${i}`
}

function fieldFor(key: string): HTMLElement | null {
  const at = key.lastIndexOf(':')
  const row = document.querySelector(`[data-collab-row="${CSS.escape(key.slice(0, at))}"]`)
  if (!row) return null
  const col = key.slice(at + 1)
  if (col.startsWith('#')) return (row.querySelectorAll(FIELDS)[Number(col.slice(1))] as HTMLElement) ?? null
  return (row.querySelector(`[data-collab-col="${CSS.escape(col)}"]`)?.querySelector(FIELDS) as HTMLElement) ?? null
}

export function useCollab({
  kind,
  projectId,
  assetId,
  guest,
  enabled = true,
  onChanged,
}: {
  kind: CollabKind
  projectId?: string | null
  assetId?: string | null
  /** A tracker link: its token. */
  guest?: string
  enabled?: boolean
  /** Someone saved a change: fetch again. Gets what was announced. */
  onChanged: (data: Record<string, unknown>) => void
}) {
  const [client] = React.useState(newClientId)
  const [people, setPeople] = React.useState<CollabPerson[]>([])
  const [you, setYou] = React.useState<string | null>(null)
  const [owner, setOwner] = React.useState<Owner | null>(null)
  const roomRef = React.useRef<string | null>(null)
  const activeRef = React.useRef(true)
  const changedRef = React.useRef(onChanged)
  React.useEffect(() => {
    changedRef.current = onChanged
  })
  const focusRef = React.useRef<string | null>(null)
  const ready = enabled && (guest ? true : !!projectId)

  const tell = React.useCallback(async () => {
    const focus = focusRef.current
    const active = activeRef.current
    try {
      const r = guest
        ? await linkFetch<PresenceReply>(guest, `/collab/${kind}/presence`, { method: 'POST', body: { client, focus, active } })
        : await api.post<PresenceReply>(`/collab/${kind}/${projectId}/presence`, { client, asset_id: assetId ?? null, focus, active })
      setPeople(r.people ?? [])
      if (r.you) setYou(r.you)
      if (r.room) roomRef.current = r.room
      if (r.owner !== undefined) setOwner(r.owner ?? null)
    } catch {
      // not shown; nothing else changes
    }
  }, [guest, kind, client, projectId, assetId])

  // The stream: people now and as they change; "changed" when data does.
  React.useEffect(() => {
    if (!ready) return
    const q = new URLSearchParams({ client })
    let url: string
    if (guest) {
      const s = linkSession(guest)
      if (s) q.set('session', s)
      url = `${API_URL}/tl/${encodeURIComponent(guest)}/collab/${kind}/stream?${q}`
    } else {
      if (assetId) q.set('asset_id', assetId)
      q.set('token', getAccessToken() ?? '')
      url = `${API_URL}/collab/${kind}/${projectId}/stream?${q}`
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const es = new EventSource(url)
    es.addEventListener('presence', (e) => {
      try {
        setPeople((JSON.parse((e as MessageEvent).data).people ?? []) as CollabPerson[])
      } catch {
        // ignore
      }
    })
    es.addEventListener('changed', (e) => {
      let data: Record<string, unknown> = {}
      try {
        data = JSON.parse((e as MessageEvent).data) as Record<string, unknown>
      } catch {
        // just "something changed"
      }
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => changedRef.current(data), 350)
    })
    return () => {
      if (timer) clearTimeout(timer)
      es.close()
    }
  }, [ready, guest, kind, projectId, assetId, client])

  // Heartbeat, and say where the cursor is as it moves.
  React.useEffect(() => {
    if (!ready) return
    void tell()
    const beat = setInterval(() => void tell(), 10_000)
    const moved = () => {
      const key = focusKey(document.activeElement)
      if (key !== focusRef.current) {
        focusRef.current = key
        void tell()
      }
    }
    const onIn = () => moved()
    const onOut = () => setTimeout(moved, 0)
    // Here or away, like Google Docs: in front, and touched lately.
    let lastInput = Date.now()
    const recheck = () => {
      const now = document.visibilityState === 'visible' && document.hasFocus() && Date.now() - lastInput < IDLE_MS
      if (now !== activeRef.current) {
        activeRef.current = now
        void tell()
      }
    }
    const touched = () => {
      lastInput = Date.now()
      if (!activeRef.current) recheck()
    }
    const idleCheck = setInterval(recheck, 15_000)
    // Closing the tab: leave at once rather than when it goes quiet.
    const bye = () => {
      if (roomRef.current) {
        try {
          navigator.sendBeacon(`${API_URL}/collab/leave`, JSON.stringify({ room: roomRef.current, client }))
        } catch {
          // it drops off by itself shortly
        }
      }
    }
    document.addEventListener('focusin', onIn)
    document.addEventListener('focusout', onOut)
    document.addEventListener('visibilitychange', recheck)
    window.addEventListener('focus', recheck)
    window.addEventListener('blur', recheck)
    window.addEventListener('pagehide', bye)
    for (const ev of ['pointerdown', 'keydown', 'wheel', 'mousemove', 'touchstart'] as const) window.addEventListener(ev, touched, { passive: true })
    return () => {
      clearInterval(beat)
      clearInterval(idleCheck)
      document.removeEventListener('focusin', onIn)
      document.removeEventListener('focusout', onOut)
      document.removeEventListener('visibilitychange', recheck)
      window.removeEventListener('focus', recheck)
      window.removeEventListener('blur', recheck)
      window.removeEventListener('pagehide', bye)
      for (const ev of ['pointerdown', 'keydown', 'wheel', 'mousemove', 'touchstart'] as const) window.removeEventListener(ev, touched)
    }
  }, [ready, tell, client])

  // Others' fields: their colour round the field, their name on it.
  const others = groupPeople(people, { client, you }, owner)
  const marks = others.filter((p) => p.focus && !p.away).map((p) => `${p.focus}\u0000${p.name}\u0000${p.color}`).join('\u0001')
  React.useEffect(() => {
    const done: HTMLElement[] = []
    for (const m of marks ? marks.split('\u0001') : []) {
      const [focus, name, color] = m.split('\u0000')
      const f = fieldFor(focus)
      if (!f) continue
      const host = f.parentElement ?? f
      f.setAttribute('data-collab-by', name)
      host.setAttribute('data-collab-name', name)
      f.style.setProperty('--collab-color', color)
      host.style.setProperty('--collab-color', color)
      done.push(f, host)
    }
    return () => {
      for (const el of done) {
        el.removeAttribute('data-collab-by')
        el.removeAttribute('data-collab-name')
        el.style.removeProperty('--collab-color')
      }
    }
  }, [marks])

  return { people: others, client, tell }
}
