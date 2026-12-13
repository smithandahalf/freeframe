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
  name: string
  color: string
  focus: string | null
  guest: boolean
  can_edit: boolean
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
  const changedRef = React.useRef(onChanged)
  React.useEffect(() => {
    changedRef.current = onChanged
  })
  const focusRef = React.useRef<string | null>(null)
  const ready = enabled && (guest ? true : !!projectId)

  const tell = React.useCallback(async () => {
    const focus = focusRef.current
    try {
      const r = guest
        ? await linkFetch<{ people: CollabPerson[] }>(guest, `/collab/${kind}/presence`, { method: 'POST', body: { client, focus } })
        : await api.post<{ people: CollabPerson[] }>(`/collab/${kind}/${projectId}/presence`, { client, asset_id: assetId ?? null, focus })
      setPeople(r.people ?? [])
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
    document.addEventListener('focusin', onIn)
    document.addEventListener('focusout', onOut)
    return () => {
      clearInterval(beat)
      document.removeEventListener('focusin', onIn)
      document.removeEventListener('focusout', onOut)
    }
  }, [ready, tell])

  // Others' fields: their colour round the field, their name on it.
  const others = people.filter((p) => p.client !== client)
  const marks = others.filter((p) => p.focus).map((p) => `${p.focus}\u0000${p.name}\u0000${p.color}`).join('\u0001')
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
