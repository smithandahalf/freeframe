/**
 * Chat (fork). See routers/chat.py.
 *
 * One live stream per signed-in tab (`ChatLive`, mounted in the dashboard)
 * brings chat events; pages listen with `onChatEvent`. Outside guests use
 * their channel's stream with the key the invite page gave them.
 */
import useSWR, { mutate as globalMutate } from 'swr'
import { api } from '@/lib/api'
import { API_URL } from '@/lib/auth-transport'

export interface ChatAuthor {
  who: string
  name: string
  color: string
  guest: boolean
}

/** A file attached to a message, or an item of the project. */
export type ChatAttachment =
  | { type: 'file'; name: string; size: number; mime: string; url: string | null; download: string | null }
  | { type: 'asset'; asset_id: string; project_id: string; name: string; asset_type: string }
  | { type: 'moment'; asset_id: string; project_id: string; name: string; t: number; tc: string; label: string }

/** What a sender attaches: an uploaded file, or a project item by id. */
export type OutgoingAttachment =
  | { type: 'file'; key: string; name: string; size: number; mime: string }
  | { type: 'asset'; asset_id: string; name: string; asset_type?: string }
  | { type: 'moment'; asset_id: string; t: number; tc?: string; label?: string }

export interface ChatMessage {
  id: string
  channel_id: string
  author: ChatAuthor
  body: string
  deleted: boolean
  mentions: string[]
  attachments?: ChatAttachment[]
  created_at: string
  edited: boolean
  reactions: { emoji: string; who: string[] }[]
  /** A reply: the message whose thread it's in. */
  thread_id?: string | null
  replies?: number
  last_reply_at?: string | null
  pinned?: boolean
}

export interface ChatChannelRow {
  id: string
  kind: 'project' | 'dm'
  name: string
  topic: string
  project_id: string | null
  project_name: string | null
  unread: number
  mentions: number
  last_message_at: string | null
}

export interface ChatMemberRow {
  who: string
  id: string
  name: string
  color: string
  guest: boolean
}

export interface ChatChannelInfo {
  id: string
  kind: 'project' | 'dm'
  name: string
  topic: string
  project_id: string | null
  project_name: string | null
  members: ChatMemberRow[]
  can_manage: boolean
  /** "u:<id>" or "g:<id>"; null for a guest who hasn't joined yet. */
  me: string | null | { who: string; name: string }
}

export type ChatEvent =
  | { kind: 'message' | 'edit'; channel_id: string; message: ChatMessage; dm?: boolean }
  | { kind: 'typing'; channel_id: string; who: string; name: string }
  | { kind: 'read' | 'channel'; channel_id: string }
  | { kind: 'open-thread'; channel_id: string; message_id: string }

export const EMOJI = ['👍', '❤️', '😂', '🎉', '👀', '✅', '🔥', '🙏', '😮', '👏']

export const CHANNELS_KEY = '/chat/channels'

export function useChatChannels(enabled = true) {
  const { data, mutate } = useSWR<ChatChannelRow[]>(enabled ? CHANNELS_KEY : null, (k: string) => api.get<ChatChannelRow[]>(k), {
    revalidateOnFocus: true,
  })
  const rows = Array.isArray(data) ? data : []
  return {
    channels: rows,
    unread: rows.reduce((n, c) => n + (c.unread || 0), 0),
    mentions: rows.reduce((n, c) => n + (c.mentions || 0), 0),
    mutate,
  }
}

// ── Events, shared by everything on the page ──────────────────────────────

const listeners = new Set<(e: ChatEvent) => void>()

export function onChatEvent(fn: (e: ChatEvent) => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function emitChatEvent(e: ChatEvent) {
  listeners.forEach((fn) => fn(e))
  if (e.kind !== 'typing') void globalMutate(CHANNELS_KEY)
}

/** An absolute stream URL (API_URL may be relative behind a proxy). */
export function streamUrl(path: string, params: Record<string, string>): string {
  const base = typeof window !== 'undefined' ? window.location.origin : 'http://localhost'
  const url = new URL(`${API_URL}${path}`, base)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  return url.toString()
}

/** Open a stream and keep it open: reconnects with a growing wait, and
 *  tells the caller when it's back so it can reload what it missed. */
export function keepStream(url: () => Promise<string | null>, onEvent: (e: ChatEvent) => void, onReconnect: () => void): () => void {
  let es: EventSource | null = null
  let stopped = false
  let tries = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const open = async () => {
    if (stopped) return
    const u = await url()
    if (stopped || !u) return
    es = new EventSource(u)
    es.addEventListener('chat', (ev) => {
      try {
        onEvent(JSON.parse((ev as MessageEvent).data) as ChatEvent)
      } catch {
        // not ours
      }
    })
    es.onopen = () => {
      if (tries > 0) onReconnect()
      tries = 0
    }
    es.onerror = () => {
      es?.close()
      es = null
      if (stopped) return
      tries += 1
      timer = setTimeout(() => void open(), Math.min(30000, 1000 * 2 ** Math.min(tries, 5)))
    }
  }
  void open()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    es?.close()
  }
}

/** "3:14 PM", or the day for older ones. */
export function when(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

export function dayLabel(iso: string): string {
  const d = new Date(iso)
  const today = new Date()
  const y = new Date()
  y.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/)
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?'
}

/** Upload a file with progress (fetch can't report it). */
export function uploadWithProgress(
  url: string,
  file: File,
  headers: Record<string, string>,
  onProgress: (fraction: number) => void,
): Promise<OutgoingAttachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total)
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as OutgoingAttachment)
        } catch {
          reject(new Error('Upload failed'))
        }
      } else {
        let detail = 'Upload failed'
        try {
          detail = JSON.parse(xhr.responseText).detail ?? detail
        } catch {
          // not JSON
        }
        reject(new Error(detail))
      }
    }
    xhr.onerror = () => reject(new Error('Upload failed: check the connection'))
    const form = new FormData()
    form.append('file', file)
    xhr.send(form)
  })
}

export function fileSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

/** A thread to open when a chat appears (from search, or an emailed link). */
let wantThread: { channel: string; id: string } | null = null
export function openThreadSoon(channel: string, id: string) {
  wantThread = { channel, id }
  emitChatEvent({ kind: 'open-thread', channel_id: channel, message_id: id })
}
export function takeWantedThread(channel: string): string | null {
  if (wantThread?.channel !== channel) return null
  const id = wantThread.id
  wantThread = null
  return id
}
