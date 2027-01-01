'use client'

/**
 * Tracker links (fork): one link to a project's VFX list, music cue sheet
 * and titles, for people outside it, who can ask to edit with a name and
 * the edit password. See routers/tracker_links.py.
 */
import { api } from '@/lib/api'
import { publicOrigin } from '@/lib/public-url'

export interface TrackerLink {
  id: string
  token: string
  title: string
  asset_id: string | null
  asset_name: string | null
  include_vfx: boolean
  include_music: boolean
  include_titles: boolean
  include_continuity?: boolean
  include_adr?: boolean
  /** The picture change list and the cut list (fork). */
  include_changes?: boolean
  include_cutlist?: boolean
  include_transcript?: boolean
  show_notes: boolean
  allow_history: boolean
  allow_previews: boolean
  /** The music tab can play the cut (fork). */
  allow_cut?: boolean
  /** The titles tab opens the designer (fork). */
  allow_design?: boolean
  has_password: boolean
  edit_enabled: boolean
  /** The tabs editors may change (fork). */
  edit_tabs?: ('vfx' | 'music' | 'titles' | 'adr')[]
  has_edit_password: boolean
  enabled: boolean
  expires_at: string | null
  created_at: string | null
}

export type TrackerLinkChange = Partial<{
  title: string
  asset_id: string | null
  latest_cut: boolean
  include_vfx: boolean
  include_music: boolean
  include_titles: boolean
  include_continuity: boolean
  include_adr: boolean
  include_changes: boolean
  include_cutlist: boolean
  include_transcript: boolean
  show_notes: boolean
  allow_history: boolean
  allow_previews: boolean
  allow_cut: boolean
  allow_design: boolean
  password: string
  edit_enabled: boolean
  edit_tabs: ('vfx' | 'music' | 'titles' | 'adr')[]
  edit_password: string
  enabled: boolean
  expires_at: string | null
}>

export interface TrackerCollaborator {
  id: string
  name: string
  can_edit: boolean
  revoked: boolean
  edits: number
  link_id: string
  link_title: string
  created_at: string | null
  last_seen_at: string | null
}

export interface TrackerChange {
  can_restore?: boolean
  id: string
  area: 'vfx' | 'music' | 'titles'
  target: string
  field: string
  old: string
  new: string
  who: string
  guest: boolean
  created_at: string | null
}

export const trackerLinkUrl = (token: string) =>
  typeof window === 'undefined' ? `/t/${token}` : `${publicOrigin()}/t/${token}`

export const createTrackerLink = (projectId: string, change: TrackerLinkChange) =>
  api.post<TrackerLink>(`/projects/${projectId}/tracker-links`, change)
export const updateTrackerLink = (id: string, change: TrackerLinkChange) => api.patch<TrackerLink>(`/tracker-links/${id}`, change)
export const deleteTrackerLink = (id: string) => api.delete(`/tracker-links/${id}`)
export const updateCollaborator = (id: string, change: { can_edit?: boolean; revoked?: boolean }) =>
  api.patch(`/tracker-collaborators/${id}`, change)

// ── On the public page ────────────────────────────────────────────────────

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'
const key = (token: string) => `ff:tl:${token}`

export function linkSession(token: string): string | null {
  try {
    return localStorage.getItem(key(token))
  } catch {
    return null
  }
}

export function setLinkSession(token: string, session: string | null) {
  try {
    if (session) localStorage.setItem(key(token), session)
    else localStorage.removeItem(key(token))
  } catch {
    // private mode: works until the tab closes
  }
}

export class LinkError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function linkFetch<T>(token: string, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const session = linkSession(token)
  const res = await fetch(`${API_URL}/tl/${encodeURIComponent(token)}${path}`, {
    method: init?.method ?? 'GET',
    headers: {
      ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(session ? { 'X-Tracker-Session': session } : {}),
    },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  if (!res.ok) {
    let detail = 'Something went wrong'
    try {
      const j = await res.json()
      detail = typeof j.detail === 'string' ? j.detail : detail
    } catch {
      // not JSON
    }
    throw new LinkError(res.status, detail)
  }
  return (res.status === 204 ? undefined : await res.json()) as T
}


const TAB_NAMES: [keyof TrackerLink, string][] = [
  ['include_vfx', 'VFX'],
  ['include_music', 'Music cues'],
  ['include_titles', 'Titles'],
  ['include_continuity', 'Continuity'],
  ['include_adr', 'ADR'],
  ['include_changes', 'Picture changes'],
  ['include_cutlist', 'Cut list'],
  ['include_transcript', 'Transcript'],
]

/** A link's title from what it shares (fork): "VFX, Music cues & Cut list",
 *  after the cut's name when it's one cut. */
export function autoLinkTitle(link: Partial<TrackerLink>, cutName?: string | null): string {
  const on = TAB_NAMES.filter(([k]) => !!link[k]).map(([, n]) => n)
  const what = on.length === 0 ? 'Trackers' : on.length === 1 ? on[0] : `${on.slice(0, -1).join(', ')} & ${on[on.length - 1]}`
  return cutName ? `${cutName} · ${what}` : what
}
