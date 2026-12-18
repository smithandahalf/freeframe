'use client'

/** Chat (fork): each project's channels and your direct messages, as a
 *  panel: the full page, or a small floating window (components/dock). */
import * as React from 'react'
import useSWR from 'swr'
import * as Popover from '@radix-ui/react-popover'
import { ArrowLeft, AtSign, Copy, Hash, Link2, MessageSquarePlus, Pin, Plus, Search, Trash2, Users, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { CHANNELS_KEY, initials, onChatEvent, openThreadSoon, uploadWithProgress, useChatChannels, when, type ChatChannelInfo, type ChatChannelRow, type ChatMessage } from '@/lib/chat'
import { ensureAccessToken, getAccessToken } from '@/lib/auth'
import { API_URL, webClientHeaders } from '@/lib/auth-transport'
import { ChatView, type ChatTransport } from '@/components/chat/chat-view'
import { DockButton } from '@/components/dock/dock-button'
import { PushSettings } from '@/components/push/push-settings'
import { useAuthStore } from '@/stores/auth-store'
import { useBreadcrumbStore } from '@/stores/breadcrumb-store'
import { cn } from '@/lib/utils'
import { mutate as globalMutate } from 'swr'
import { publicOrigin } from '@/lib/public-url'

export function ChatPanel({
  current,
  onOpen,
  compact = false,
}: {
  current: string | null
  onOpen: (id: string | null) => void
  /** A small window: the list or one conversation at a time. */
  compact?: boolean
}) {
  const { channels } = useChatChannels()
  const { user } = useAuthStore()
  const open = onOpen

  // Open the first channel when none is picked and there's room for both.
  const first = channels[0]?.id
  React.useEffect(() => {
    if (!compact && !current && first && typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches) {
      onOpen(first)
    }
  }, [compact, current, first, onOpen])

  const groups = new Map<string, { name: string; projectId: string; rows: ChatChannelRow[] }>()
  for (const c of channels.filter((c) => c.kind === 'project')) {
    const g = groups.get(c.project_id!) ?? { name: c.project_name ?? 'Project', projectId: c.project_id!, rows: [] }
    g.rows.push(c)
    groups.set(c.project_id!, g)
  }
  const dms = channels.filter((c) => c.kind === 'dm').sort((a, b) => (b.last_message_at ?? '').localeCompare(a.last_message_at ?? ''))

  return (
    <div className={cn('flex bg-bg-primary', compact ? 'h-full w-full' : 'absolute inset-0')}>
      <aside className={cn('w-full shrink-0 overflow-y-auto border-r border-border py-3', !compact && 'md:block md:w-72', current ? 'hidden' : 'block')}>
        <div className="flex items-center justify-between px-4 pb-2">
          <h1 className="text-base font-semibold text-text-primary">Chat</h1>
          {/* With a chat open these sit at the right of its header, as on
              Sound effects (fork); here only while none is open. */}
          {!current && (
            <span className="flex items-center gap-1">
              <PushSettings />
              {!compact && <DockButton name="chat" chat={current} />}
            </span>
          )}
        </div>
        <SearchChats channels={channels} onGo={(m) => {
          openThreadSoon(m.channel_id, m.thread_id ?? m.id)
          open(m.channel_id)
        }} />
        {[...groups.values()].map((g) => (
          <div key={g.projectId} className="mt-2">
            <div className="group flex items-center justify-between px-4 py-1">
              <span className="truncate text-[11px] font-medium uppercase tracking-wide text-text-tertiary">{g.name}</span>
              <NewChannel projectId={g.projectId} onMade={(id) => open(id)} />
            </div>
            {g.rows.map((c) => (
              <ChannelRow key={c.id} c={c} on={c.id === current} onClick={() => open(c.id)} />
            ))}
          </div>
        ))}
        <div className="mt-4">
          <div className="flex items-center justify-between px-4 py-1">
            <span className="text-[11px] font-medium uppercase tracking-wide text-text-tertiary">Direct messages</span>
            <NewDm onMade={(id) => open(id)} />
          </div>
          {dms.map((c) => (
            <ChannelRow key={c.id} c={c} on={c.id === current} onClick={() => open(c.id)} />
          ))}
          {dms.length === 0 && <p className="px-4 py-1 text-xs text-text-tertiary">None yet: use + to message someone.</p>}
        </div>
        {channels.length === 0 && <p className="px-4 py-6 text-sm text-text-tertiary">Join a project to chat with its people.</p>}
      </aside>
      <main className={cn('min-w-0 flex-1', current ? 'block' : compact ? 'hidden' : 'hidden md:block')}>
        {current && user?.id ? (
          <Conversation key={current} id={current} me={`u:${user.id}`} onBack={() => open(null)} compact={compact} />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-text-tertiary">Pick a chat</div>
        )}
      </main>
    </div>
  )
}

function ChannelRow({ c, on, onClick }: { c: ChatChannelRow; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn('flex w-full items-center gap-2 px-4 py-1.5 text-left text-sm', on ? 'bg-white/[0.07] text-text-primary' : 'text-text-secondary hover:bg-white/[0.03]', c.unread > 0 && 'font-semibold text-text-primary')}
    >
      {c.kind === 'project' ? <Hash className="h-3.5 w-3.5 shrink-0 text-text-tertiary" /> : <Users className="h-3.5 w-3.5 shrink-0 text-text-tertiary" />}
      <span className="min-w-0 flex-1 truncate">{c.name}</span>
      {c.mentions > 0 ? (
        <span className="rounded-full bg-status-error px-1.5 text-[10px] font-bold text-white">{c.mentions}</span>
      ) : c.unread > 0 ? (
        <span className="h-2 w-2 rounded-full bg-accent" />
      ) : null}
    </button>
  )
}

function Conversation({ id, me, onBack, compact }: { id: string; me: string; onBack: () => void; compact: boolean }) {
  const { data: channel, error, mutate } = useSWR<ChatChannelInfo>(`/chat/channels/${id}`, (k: string) => api.get<ChatChannelInfo>(k))
  // The top bar's path on the full page (fork): Chat › project › #channel.
  const setExtraCrumbs = useBreadcrumbStore((s) => s.setExtraCrumbs)
  const project = channel?.project_name ?? null
  const projectId = channel?.project_id ?? null
  const where = channel ? (channel.kind === 'project' ? `#${channel.name}` : channel.name) : null
  React.useEffect(() => {
    if (compact || !where) return
    setExtraCrumbs([
      ...(project && projectId ? [{ label: project, href: `/projects/${projectId}` }] : []),
      { label: where },
    ])
    return () => setExtraCrumbs([])
  }, [compact, where, project, projectId, setExtraCrumbs])
  const transport = React.useMemo<ChatTransport>(
    () => ({
      load: (before) => api.get(`/chat/channels/${id}/messages${before ? `?before=${before}` : ''}`),
      send: (body, mentions, attachments, threadId) => api.post(`/chat/channels/${id}/messages`, { body, mentions, attachments, thread_id: threadId ?? null }),
      thread: (mid) => api.get(`/chat/messages/${mid}/thread`),
      pin: (mid, on) => (on ? api.post(`/chat/messages/${mid}/pin`, {}) : api.delete(`/chat/messages/${mid}/pin`)),
      upload: async (file, onProgress) => {
        const token = getAccessToken() ?? (await ensureAccessToken())
        return uploadWithProgress(`${API_URL}/chat/channels/${id}/files`, file, { ...webClientHeaders(), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, onProgress)
      },
      items: async (q) => {
        const ch = await api.get<{ project_id: string | null }>(`/chat/channels/${id}`)
        return ch.project_id ? api.get(`/projects/${ch.project_id}/chat/items?q=${encodeURIComponent(q)}`) : []
      },
      edit: (mid, body) => api.patch(`/chat/messages/${mid}`, { body }),
      remove: (mid) => api.delete(`/chat/messages/${mid}`),
      react: (mid, emoji, on) => (on ? api.post(`/chat/messages/${mid}/reactions`, { emoji }) : api.delete(`/chat/messages/${mid}/reactions?emoji=${encodeURIComponent(emoji)}`)),
      typing: () => api.post(`/chat/channels/${id}/typing`, {}),
      read: async () => {
        await api.post(`/chat/channels/${id}/read`, {})
        void globalMutate(CHANNELS_KEY)
      },
    }),
    [id],
  )
  if (error) return <div className="p-6 text-sm text-status-error">{error instanceof ApiError ? error.detail : "Couldn't open this chat"}</div>
  if (!channel) return <div className="p-6 text-sm text-text-tertiary">Loading…</div>
  return (
    <ChatView
      channel={channel}
      me={me}
      transport={transport}
      header={
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5 sm:px-5">
          <button type="button" onClick={onBack} aria-label="Back" className={cn('rounded p-1 text-text-secondary hover:bg-bg-hover', !compact && 'md:hidden')}>
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1 truncate text-sm font-semibold text-text-primary">
              {channel.kind === 'project' && <Hash className="h-4 w-4 text-text-tertiary" />}
              {channel.name}
              {channel.project_name && <span className="ml-1 truncate text-xs font-normal text-text-tertiary">· {channel.project_name}</span>}
            </p>
            {channel.topic && <p className="truncate text-xs text-text-tertiary">{channel.topic}</p>}
          </div>
          <Pins channel={channel} />
          <Members channel={channel} />
          {channel.can_manage && !compact && <Outsiders channel={channel} onChange={() => void mutate()} />}
          {/* Notifications and the window buttons, far right, as on Sound effects. */}
          <span aria-hidden className="mx-1 h-5 w-px bg-border" />
          <PushSettings />
          {!compact && <DockButton name="chat" chat={id} />}
        </div>
      }
    />
  )
}

function Members({ channel }: { channel: ChatChannelInfo }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="flex items-center -space-x-1.5 rounded px-1 py-0.5 hover:bg-bg-hover" aria-label="Who's here">
          {channel.members.slice(0, 4).map((m) => (
            <span key={m.who} className="flex h-6 w-6 items-center justify-center rounded-full text-[9px] font-semibold text-black ring-2 ring-bg-primary" style={{ background: m.color }}>
              {initials(m.name)}
            </span>
          ))}
          <span className="pl-2.5 text-xs text-text-tertiary">{channel.members.length}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 max-h-80 w-64 overflow-y-auto rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
          {channel.members.map((m) => (
            <div key={m.who} className="flex items-center gap-2 px-2 py-1.5 text-sm text-text-primary">
              <span className="flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-semibold text-black" style={{ background: m.color }}>
                {initials(m.name)}
              </span>
              <span className="min-w-0 flex-1 truncate">{m.name}</span>
              {m.guest && <span className="rounded bg-white/10 px-1 text-[10px] text-text-tertiary">guest</span>}
            </div>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

type Invites = { invites: { id: string; token: string; label: string; guests: number }[]; guests: { id: string; name: string; email: string }[] }

function Outsiders({ channel, onChange }: { channel: ChatChannelInfo; onChange: () => void }) {
  const [open, setOpen] = React.useState(false)
  const { data, mutate } = useSWR<Invites>(open ? `/chat/channels/${channel.id}/invites` : null, (k: string) => api.get<Invites>(k))
  const [copied, setCopied] = React.useState<string | null>(null)
  const link = (token: string) => `${publicOrigin()}/c/${token}`
  const copy = async (token: string) => {
    await navigator.clipboard.writeText(link(token))
    setCopied(token)
    setTimeout(() => setCopied(null), 1500)
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-bg-hover" title="Let someone without an account into this channel">
          <Link2 className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Invite outside</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-80 rounded-lg border border-border bg-bg-elevated p-3 shadow-xl">
          <p className="text-xs text-text-secondary">
            Anyone with a link can join <span className="text-text-primary">#{channel.name}</span> by typing their name: they see this channel only,
            nothing else in the project.
          </p>
          <button
            type="button"
            onClick={async () => {
              const label = window.prompt('Who is this link for? (only you see this)', '') ?? ''
              const r = await api.post<{ token: string }>(`/chat/channels/${channel.id}/invites`, { label })
              await mutate()
              void copy(r.token)
            }}
            className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-xs font-medium text-text-inverse"
          >
            <Plus className="h-3.5 w-3.5" /> New link (copied)
          </button>
          {data?.invites.map((i) => (
            <div key={i.id} className="mt-2 flex items-center gap-2 rounded-md bg-bg-tertiary px-2 py-1.5 text-xs">
              <span className="min-w-0 flex-1 truncate text-text-primary">{i.label || 'Link'} · {i.guests} joined</span>
              <button type="button" onClick={() => void copy(i.token)} className="text-text-secondary hover:text-text-primary" aria-label="Copy link">
                {copied === i.token ? '✓' : <Copy className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                aria-label="Turn off link"
                onClick={async () => {
                  if (!window.confirm('Turn off this link? Everyone who joined with it leaves the channel.')) return
                  await api.delete(`/chat/invites/${i.id}`)
                  await mutate()
                  onChange()
                }}
                className="text-text-tertiary hover:text-status-error"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          {!!data?.guests.length && (
            <>
              <p className="mt-3 text-[11px] uppercase tracking-wide text-text-tertiary">Guests</p>
              {data.guests.map((g) => (
                <div key={g.id} className="flex items-center gap-2 py-1 text-xs text-text-primary">
                  <span className="min-w-0 flex-1 truncate">{g.name}{g.email ? ` · ${g.email}` : ''}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.delete(`/chat/guests/${g.id}`)
                      await mutate()
                      onChange()
                    }}
                    className="text-text-tertiary hover:text-status-error"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function NewChannel({ projectId, onMade }: { projectId: string; onMade: (id: string) => void }) {
  return (
    <button
      type="button"
      aria-label="New channel"
      title="New channel"
      onClick={async () => {
        const name = window.prompt('Channel name (e.g. vfx, music, turnover)')
        if (!name?.trim()) return
        try {
          const r = await api.post<{ id: string }>(`/projects/${projectId}/chat/channels`, { name })
          await globalMutate(CHANNELS_KEY)
          onMade(r.id)
        } catch (err) {
          window.alert(err instanceof ApiError ? err.detail : "Couldn't make that channel")
        }
      }}
      className="rounded p-0.5 text-text-tertiary opacity-0 hover:text-text-primary group-hover:opacity-100 max-md:opacity-100"
    >
      <Plus className="h-3.5 w-3.5" />
    </button>
  )
}

function NewDm({ onMade }: { onMade: (id: string) => void }) {
  const [open, setOpen] = React.useState(false)
  const [q, setQ] = React.useState('')
  const [picked, setPicked] = React.useState<string[]>([])
  type Person = { id: string; name: string; email: string; color: string }
  const { data } = useSWR<Person[]>(open ? '/chat/people' : null, (k: string) => api.get<Person[]>(k))
  const people = (data ?? []).filter((p) => `${p.name} ${p.email}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <Popover.Root open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setPicked([]); setQ('') } }}>
      <Popover.Trigger asChild>
        <button type="button" aria-label="New message" title="New message" className="rounded p-0.5 text-text-tertiary hover:text-text-primary">
          <MessageSquarePlus className="h-3.5 w-3.5" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-50 w-72 rounded-lg border border-border bg-bg-elevated p-2 shadow-xl">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Message who?" className="h-8 w-full rounded-md border border-border bg-bg-tertiary px-2 text-sm text-text-primary focus:outline-none" />
          <div className="mt-1 max-h-60 overflow-y-auto">
            {people.map((p) => (
              <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text-primary hover:bg-bg-hover">
                <input type="checkbox" checked={picked.includes(p.id)} onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, p.id] : cur.filter((x) => x !== p.id)))} />
                <span className="flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-semibold text-black" style={{ background: p.color }}>
                  {initials(p.name)}
                </span>
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
              </label>
            ))}
          </div>
          <button
            type="button"
            disabled={!picked.length}
            onClick={async () => {
              const r = await api.post<{ id: string }>('/chat/dm', { user_ids: picked })
              setOpen(false)
              await globalMutate(CHANNELS_KEY)
              onMade(r.id)
            }}
            className="mt-2 w-full rounded-md bg-accent py-1.5 text-xs font-medium text-text-inverse disabled:opacity-40"
          >
            Message {picked.length > 1 ? `${picked.length} people` : ''}
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Find messages across your chats, or the ones that @mention you (fork). */
function SearchChats({ channels, onGo }: { channels: ChatChannelRow[]; onGo: (m: ChatMessage) => void }) {
  const [q, setQ] = React.useState('')
  const [mine, setMine] = React.useState(false)
  const [hits, setHits] = React.useState<ChatMessage[] | null>(null)
  React.useEffect(() => {
    const words = q.trim()
    if (!words && !mine) return
    let live = true
    const t = setTimeout(() => {
      api.get<ChatMessage[]>(`/chat/search?q=${encodeURIComponent(words)}${mine ? '&mentions=true' : ''}`)
        .then((r) => live && setHits(r))
        .catch(() => live && setHits([]))
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [q, mine])
  const active = !!q.trim() || mine
  const names = new Map(channels.map((c) => [c.id, c.kind === 'project' ? `#${c.name}${c.project_name ? ` · ${c.project_name}` : ''}` : c.name]))
  return (
    <div className="px-3 pb-2">
      <div className="flex items-center gap-1">
        <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-bg-tertiary px-2 py-1">
          <Search className="h-3.5 w-3.5 shrink-0 text-text-tertiary" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQ('')}
            placeholder="Search messages"
            className="min-w-0 flex-1 bg-transparent text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none"
          />
          {q && (
            <button type="button" aria-label="Clear" onClick={() => setQ('')} className="text-text-tertiary hover:text-text-primary">
              <X className="h-3 w-3" />
            </button>
          )}
        </label>
        <button
          type="button"
          title="Messages that mention you"
          aria-pressed={mine}
          onClick={() => setMine((v) => !v)}
          className={cn('rounded-md border p-1.5', mine ? 'border-accent/50 bg-accent/15 text-accent' : 'border-border text-text-tertiary hover:bg-bg-hover hover:text-text-primary')}
        >
          <AtSign className="h-3.5 w-3.5" />
        </button>
      </div>
      {active && (
        <div className="mt-1.5 max-h-72 overflow-y-auto rounded-md border border-border bg-bg-secondary">
          {hits === null && <p className="px-3 py-2 text-xs text-text-tertiary">Searching…</p>}
          {hits?.length === 0 && <p className="px-3 py-2 text-xs text-text-tertiary">Nothing found</p>}
          {hits?.map((m) => (
            <button key={m.id} type="button" onClick={() => onGo(m)} className="block w-full border-b border-border/50 px-3 py-1.5 text-left last:border-0 hover:bg-white/[0.04]">
              <span className="flex items-baseline gap-1.5 text-[11px] text-text-tertiary">
                <span className="font-medium text-text-secondary">{m.author.name}</span>
                <span className="min-w-0 flex-1 truncate">{names.get(m.channel_id) ?? ''}{m.thread_id ? ' · in a thread' : ''}</span>
                <span className="shrink-0">{when(m.created_at)}</span>
              </span>
              <span className="line-clamp-2 text-xs text-text-primary">{m.body || (m.attachments?.length ? 'Attachment' : '')}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** What's pinned in this chat (fork). */
function Pins({ channel }: { channel: ChatChannelInfo }) {
  const [open, setOpen] = React.useState(false)
  const { data, mutate } = useSWR<ChatMessage[]>(`/chat/channels/${channel.id}/pins`, (k: string) => api.get<ChatMessage[]>(k))
  React.useEffect(
    () =>
      onChatEvent((e) => {
        if (e.channel_id === channel.id && e.kind === 'edit') void mutate()
      }),
    [channel.id, mutate],
  )
  const n = data?.length ?? 0
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" title="Pinned" aria-label="Pinned messages" className={cn('flex items-center gap-1 rounded px-1.5 py-1 text-xs hover:bg-bg-hover', n ? 'text-text-secondary' : 'text-text-tertiary')}>
          <Pin className="h-3.5 w-3.5" />
          {n > 0 && n}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 max-h-96 w-80 overflow-y-auto rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
          <p className="px-2 py-1.5 text-xs font-medium text-text-secondary">Pinned</p>
          {n === 0 && <p className="px-2 pb-2 text-xs text-text-tertiary">Nothing pinned yet. Hover a message and use the pin.</p>}
          {data?.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                setOpen(false)
                openThreadSoon(channel.id, m.thread_id ?? m.id)
              }}
              className="block w-full rounded px-2 py-1.5 text-left hover:bg-bg-hover"
            >
              <span className="flex items-baseline gap-1.5 text-[11px] text-text-tertiary">
                <span className="font-medium text-text-secondary">{m.author.name}</span>
                <span>{when(m.created_at)}</span>
              </span>
              <span className="line-clamp-3 text-xs text-text-primary">{m.body || (m.attachments?.length ? 'Attachment' : '')}</span>
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
