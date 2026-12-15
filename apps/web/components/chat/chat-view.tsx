'use client'

/** One conversation (fork): its messages, and a box to write in. Used for
 *  the people on the server and, through a different `transport`, for an
 *  outside guest on an invite link. */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import Link from 'next/link'
import { Check, Clapperboard, FileText, Film, FolderOpen, Image as ImageIcon, MessageSquare, Music, Paperclip, Pencil, Pin, PinOff, SmilePlus, Trash2, Upload, X } from 'lucide-react'
import { dayLabel, EMOJI, fileSize, initials, onChatEvent, takeWantedThread, when, type ChatAttachment, type ChatChannelInfo, type ChatEvent, type ChatMemberRow, type ChatMessage, type OutgoingAttachment } from '@/lib/chat'
import { cn } from '@/lib/utils'

export interface ChatTransport {
  load: (before?: string) => Promise<{ messages: ChatMessage[]; more: boolean }>
  send: (body: string, mentions: string[], attachments: OutgoingAttachment[], threadId?: string) => Promise<ChatMessage>
  /** A thread: the message that started it and its replies. */
  thread?: (id: string) => Promise<{ parent: ChatMessage; replies: ChatMessage[] }>
  pin?: (id: string, on: boolean) => Promise<unknown>
  /** Store a file for the next message. */
  upload: (file: File, onProgress: (fraction: number) => void) => Promise<OutgoingAttachment>
  /** Items of the project to attach (people with accounts only). */
  items?: (q: string) => Promise<{ id: string; name: string; asset_type: string }[]>
  edit: (id: string, body: string) => Promise<unknown>
  remove: (id: string) => Promise<unknown>
  react: (id: string, emoji: string, on: boolean) => Promise<unknown>
  typing: () => Promise<unknown>
  read?: () => Promise<unknown>
}

const GROUP_MS = 5 * 60 * 1000

export function ChatView({
  channel,
  me,
  transport,
  header,
}: {
  channel: ChatChannelInfo
  /** "u:<id>" or "g:<id>" */
  me: string
  transport: ChatTransport
  header?: React.ReactNode
}) {
  const [messages, setMessages] = React.useState<ChatMessage[]>([])
  const [more, setMore] = React.useState(false)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [typers, setTypers] = React.useState<Record<string, { name: string; until: number }>>({})
  const [editing, setEditing] = React.useState<string | null>(null)
  const [thread, setThread] = React.useState<string | null>(() => takeWantedThread(channel.id))
  const listRef = React.useRef<HTMLDivElement>(null)
  const atBottom = React.useRef(true)
  const transportRef = React.useRef(transport)
  React.useEffect(() => {
    transportRef.current = transport
  }, [transport])

  const scrollDown = () => {
    requestAnimationFrame(() => {
      const el = listRef.current
      if (el) el.scrollTop = el.scrollHeight
    })
  }

  // The latest messages, and again whenever the stream comes back.
  React.useEffect(() => {
    let live = true
    transportRef.current
      .load()
      .then((r) => {
        if (!live) return
        setMessages(r.messages)
        setMore(r.more)
        setLoading(false)
        scrollDown()
        void transportRef.current.read?.()
      })
      .catch(() => {
        if (live) {
          setError("Couldn't load this chat")
          setLoading(false)
        }
      })
    return () => {
      live = false
    }
  }, [channel.id])

  React.useEffect(
    () =>
      onChatEvent((e: ChatEvent) => {
        if (e.channel_id !== channel.id) return
        if (e.kind === 'open-thread') {
          takeWantedThread(channel.id)
          setThread(e.message_id)
          return
        }
        if ((e.kind === 'message' || e.kind === 'edit') && e.message.thread_id) return // shown in its thread
        if (e.kind === 'message' || e.kind === 'edit') {
          const m = e.message
          setMessages((cur) => {
            const i = cur.findIndex((x) => x.id === m.id)
            if (i >= 0) return cur.map((x) => (x.id === m.id ? m : x))
            return e.kind === 'message' ? [...cur, m] : cur
          })
          if (e.kind === 'message') {
            setTypers((t) => {
              const n = { ...t }
              delete n[m.author.who]
              return n
            })
            if (atBottom.current) scrollDown()
            if (!document.hidden && atBottom.current && m.author.who !== me) void transportRef.current.read?.()
          }
        } else if (e.kind === 'typing' && e.who !== me) {
          setTypers((t) => ({ ...t, [e.who]: { name: e.name, until: Date.now() + 5000 } }))
        }
      }),
    [channel.id, me],
  )

  // Typing notes fade after a few seconds.
  React.useEffect(() => {
    const t = setInterval(() => {
      setTypers((cur) => {
        const now = Date.now()
        const left = Object.fromEntries(Object.entries(cur).filter(([, v]) => v.until > now))
        return Object.keys(left).length === Object.keys(cur).length ? cur : left
      })
    }, 1500)
    return () => clearInterval(t)
  }, [])

  const older = async () => {
    if (!messages.length) return
    const el = listRef.current
    const before = el ? el.scrollHeight - el.scrollTop : 0
    const r = await transport.load(messages[0].id)
    setMessages((cur) => [...r.messages, ...cur])
    setMore(r.more)
    requestAnimationFrame(() => {
      if (el) el.scrollTop = el.scrollHeight - before
    })
  }

  const send = async (body: string, mentions: string[], attachments: OutgoingAttachment[]) => {
    const m = await transport.send(body, mentions, attachments)
    setMessages((cur) => (cur.some((x) => x.id === m.id) ? cur : [...cur, m]))
    scrollDown()
  }

  const typingNames = Object.values(typers).map((t) => t.name)

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {thread && transport.thread && (
        <Thread key={thread} id={thread} channel={channel} me={me} transport={transport} onClose={() => setThread(null)} />
      )}
      {header}
      <div
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget
          const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60
          if (bottom && !atBottom.current) void transport.read?.()
          atBottom.current = bottom
          if (el.scrollTop < 40 && more && !loading) void older()
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-5"
      >
        {more && (
          <button type="button" onClick={() => void older()} className="mx-auto mb-3 block rounded-full bg-bg-tertiary px-3 py-1 text-xs text-text-secondary hover:bg-bg-hover">
            Older messages
          </button>
        )}
        {loading && <p className="py-6 text-center text-sm text-text-tertiary">Loading…</p>}
        {error && <p className="py-6 text-center text-sm text-status-error">{error}</p>}
        {!loading && !error && messages.length === 0 && (
          <div className="py-10 text-center text-sm text-text-tertiary">
            {channel.kind === 'project' ? `This is the start of #${channel.name}.` : 'No messages yet. Say hello.'}
          </div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1]
          const newDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString()
          const grouped = !newDay && prev && prev.author.who === m.author.who && +new Date(m.created_at) - +new Date(prev.created_at) < GROUP_MS
          return (
            <React.Fragment key={m.id}>
              {newDay && (
                <div className="my-3 flex items-center gap-3 text-[11px] text-text-tertiary">
                  <span className="h-px flex-1 bg-border" />
                  {dayLabel(m.created_at)}
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
              <Message
                m={m}
                me={me}
                grouped={!!grouped}
                editing={editing === m.id}
                members={channel.members}
                onEdit={() => setEditing(m.id)}
                onCancel={() => setEditing(null)}
                onSave={async (body) => {
                  await transport.edit(m.id, body)
                  setEditing(null)
                }}
                onDelete={() => {
                  if (window.confirm('Delete this message?')) void transport.remove(m.id)
                }}
                onReact={(emoji, on) => void transport.react(m.id, emoji, on)}
                onThread={transport.thread ? () => setThread(m.id) : undefined}
                onPin={transport.pin ? (on) => void transport.pin?.(m.id, on) : undefined}
              />
            </React.Fragment>
          )
        })}
      </div>
      <div className="h-5 px-4 text-[11px] text-text-tertiary">
        {typingNames.length > 0 && `${typingNames.slice(0, 3).join(', ')} ${typingNames.length === 1 ? 'is' : 'are'} typing…`}
      </div>
      <Composer
        placeholder={channel.kind === 'project' ? `Message #${channel.name}` : `Message ${channel.name}`}
        members={channel.members.filter((x) => x.who !== me && !x.guest)}
        onSend={send}
        onTyping={() => void transport.typing()}
        upload={transport.upload}
        items={channel.kind === 'project' ? transport.items : undefined}
      />
    </div>
  )
}

/** Links, @names and timecodes, as text with a little shape. */
function Rich({ text, mentions, members }: { text: string; mentions: string[]; members: ChatMemberRow[] }) {
  const names = members.filter((m) => mentions.includes(m.id)).map((m) => m.name)
  const parts: React.ReactNode[] = []
  const re = /(https?:\/\/[^\s<]+)|(@[\w.'-]+(?: [\w.'-]+)?)|(\b\d{2}:\d{2}:\d{2}[:;]\d{2}\b)/g
  let last = 0
  let k = 0
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0
    if (at > last) parts.push(text.slice(last, at))
    if (m[1]) {
      parts.push(
        <a key={k++} href={m[1]} target="_blank" rel="noreferrer" className="text-accent underline-offset-2 hover:underline">
          {m[1]}
        </a>,
      )
    } else if (m[2]) {
      const who = m[2].slice(1)
      const real = names.some((n) => who.toLowerCase().startsWith(n.split(' ')[0].toLowerCase()))
      parts.push(
        <span key={k++} className={real ? 'rounded bg-accent/15 px-0.5 font-medium text-accent' : undefined}>
          {m[2]}
        </span>,
      )
    } else {
      parts.push(
        <span key={k++} className="rounded bg-white/10 px-1 font-mono text-[12px]">
          {m[3]}
        </span>,
      )
    }
    last = at + m[0].length
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}

function Message({
  m, me, grouped, editing, members, onEdit, onCancel, onSave, onDelete, onReact, onThread, onPin, inThread = false,
}: {
  m: ChatMessage
  me: string
  grouped: boolean
  editing: boolean
  members: ChatMemberRow[]
  onEdit: () => void
  onCancel: () => void
  onSave: (body: string) => Promise<void>
  onDelete: () => void
  onReact: (emoji: string, on: boolean) => void
  onThread?: () => void
  onPin?: (on: boolean) => void
  inThread?: boolean
}) {
  const mine = m.author.who === me
  const [picker, setPicker] = React.useState(false)
  const [draft, setDraft] = React.useState(m.body)
  const forMe = me.startsWith('u:') && m.mentions.includes(me.slice(2))
  return (
    <div className={cn('group relative flex gap-2.5 rounded-md px-1.5 hover:bg-white/[0.025]', grouped ? 'py-0.5' : 'mt-2 py-1', forMe && 'bg-accent/[0.06]')}>
      <div className="w-8 shrink-0">
        {!grouped && (
          <span className="flex h-8 w-8 items-center justify-center rounded-full text-[11px] font-semibold text-black" style={{ background: m.author.color }}>
            {initials(m.author.name)}
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        {!grouped && (
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-semibold text-text-primary">{m.author.name}</span>
            {m.author.guest && <span className="rounded bg-white/10 px-1 text-[10px] text-text-tertiary">guest</span>}
            <span className="text-[11px] text-text-tertiary">{when(m.created_at)}</span>
            {m.pinned && (
              <span className="inline-flex items-center gap-0.5 text-[10px] text-text-tertiary">
                <Pin className="h-3 w-3" /> pinned
              </span>
            )}
          </div>
        )}
        {m.deleted ? (
          <p className="text-sm italic text-text-tertiary">Message deleted</p>
        ) : editing ? (
          <div className="mt-1">
            <textarea
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (draft.trim()) void onSave(draft.trim())
                }
                if (e.key === 'Escape') onCancel()
              }}
              rows={Math.min(8, draft.split('\n').length + 1)}
              className="w-full resize-none rounded-md border border-border bg-bg-tertiary px-2 py-1.5 text-sm text-text-primary focus:outline-none"
            />
            <div className="mt-1 flex gap-2 text-xs">
              <button type="button" onClick={() => draft.trim() && void onSave(draft.trim())} className="inline-flex items-center gap-1 text-accent">
                <Check className="h-3.5 w-3.5" /> Save
              </button>
              <button type="button" onClick={onCancel} className="inline-flex items-center gap-1 text-text-tertiary">
                <X className="h-3.5 w-3.5" /> Cancel
              </button>
            </div>
          </div>
        ) : (
          m.body ? (
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-text-primary">
              <Rich text={m.body} mentions={m.mentions} members={members} />
              {m.edited && <span className="ml-1 text-[10px] text-text-tertiary">(edited)</span>}
            </p>
          ) : null
        )}
        {!m.deleted && !!m.attachments?.length && (
          <div className="mt-1.5 flex flex-wrap gap-2">
            {m.attachments.map((a, i) => (
              <Attachment key={i} a={a} />
            ))}
          </div>
        )}
        {!inThread && !!m.replies && onThread && (
          <button type="button" onClick={onThread} className="mt-1 inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-xs font-medium text-accent hover:bg-accent/10">
            <MessageSquare className="h-3.5 w-3.5" />
            {m.replies} {m.replies === 1 ? 'reply' : 'replies'}
            {m.last_reply_at && <span className="font-normal text-text-tertiary">· {when(m.last_reply_at)}</span>}
          </button>
        )}
        {m.reactions.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {m.reactions.map((r) => {
              const on = r.who.includes(me)
              const names = r.who.map((w) => members.find((x) => x.who === w)?.name ?? 'someone').join(', ')
              return (
                <button
                  key={r.emoji}
                  type="button"
                  title={names}
                  onClick={() => onReact(r.emoji, !on)}
                  className={cn('inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs', on ? 'border-accent/50 bg-accent/15' : 'border-border bg-bg-tertiary hover:bg-bg-hover')}
                >
                  {r.emoji} <span className="text-text-secondary">{r.who.length}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>
      {!m.deleted && !editing && (
        <div className="absolute -top-3 right-2 hidden items-center gap-0.5 rounded-md border border-border bg-bg-elevated p-0.5 shadow group-hover:flex group-focus-within:flex">
          <button type="button" aria-label="React" onClick={() => setPicker((v) => !v)} className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary">
            <SmilePlus className="h-3.5 w-3.5" />
          </button>
          {onThread && !inThread && (
            <button type="button" aria-label="Reply in thread" title="Reply in thread" onClick={onThread} className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary">
              <MessageSquare className="h-3.5 w-3.5" />
            </button>
          )}
          {onPin && (
            <button type="button" aria-label={m.pinned ? 'Unpin' : 'Pin'} title={m.pinned ? 'Unpin' : 'Pin to this chat'} onClick={() => onPin(!m.pinned)} className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary">
              {m.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
            </button>
          )}
          {mine && (
            <>
              <button type="button" aria-label="Edit" onClick={() => { setDraft(m.body); onEdit() }} className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary">
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button type="button" aria-label="Delete" onClick={onDelete} className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-status-error">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      )}
      {picker && (
        <div className="absolute right-2 top-5 z-10 flex gap-0.5 rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
          {EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => {
                setPicker(false)
                const has = m.reactions.find((r) => r.emoji === e)?.who.includes(me)
                onReact(e, !has)
              }}
              className="rounded p-1 text-base hover:bg-bg-hover"
            >
              {e}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

type Pending = { id: string; name: string; progress: number; done?: OutgoingAttachment; error?: string }

function Composer({
  placeholder,
  members,
  onSend,
  onTyping,
  upload,
  items,
}: {
  placeholder: string
  members: ChatMemberRow[]
  onSend: (body: string, mentions: string[], attachments: OutgoingAttachment[]) => Promise<void>
  onTyping: () => void
  upload: ChatTransport['upload']
  items?: ChatTransport['items']
}) {
  const [pending, setPending] = React.useState<Pending[]>([])
  const [dragging, setDragging] = React.useState(false)
  const fileRef = React.useRef<HTMLInputElement>(null)
  const addFiles = (files: FileList | File[]) => {
    for (const f of Array.from(files).slice(0, 10)) {
      const id = `${Date.now()}-${Math.random()}`
      setPending((cur) => [...cur, { id, name: f.name || 'pasted image', progress: 0 }])
      upload(f, (p) => setPending((cur) => cur.map((x) => (x.id === id ? { ...x, progress: p } : x))))
        .then((done) => setPending((cur) => cur.map((x) => (x.id === id ? { ...x, progress: 1, done } : x))))
        .catch((e: Error) => setPending((cur) => cur.map((x) => (x.id === id ? { ...x, error: e.message } : x))))
    }
  }
  const addItem = (it: { id: string; name: string; asset_type: string }) => {
    setPending((cur) => [...cur, { id: `a-${it.id}-${Date.now()}`, name: it.name, progress: 1, done: { type: 'asset', asset_id: it.id, name: it.name, asset_type: it.asset_type } }])
  }
  const uploading = pending.some((p) => !p.done && !p.error)
  const [text, setText] = React.useState('')
  const [mentions, setMentions] = React.useState<ChatMemberRow[]>([])
  const [query, setQuery] = React.useState<string | null>(null)
  const [pick, setPick] = React.useState(0)
  const [sending, setSending] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const lastTyping = React.useRef(0)
  const ref = React.useRef<HTMLTextAreaElement>(null)

  const matches = query === null ? [] : members.filter((m) => m.name.toLowerCase().includes(query.toLowerCase())).slice(0, 6)

  const onChange = (v: string, caret: number) => {
    setText(v)
    setFailed(false)
    const before = v.slice(0, caret)
    const m = before.match(/(?:^|\s)@([\w.'-]*)$/)
    setQuery(m ? m[1] : null)
    setPick(0)
    const now = Date.now()
    if (v.trim() && now - lastTyping.current > 3000) {
      lastTyping.current = now
      onTyping()
    }
  }

  const choose = (m: ChatMemberRow) => {
    const el = ref.current
    const caret = el?.selectionStart ?? text.length
    const before = text.slice(0, caret).replace(/@([\w.'-]*)$/, `@${m.name} `)
    const next = before + text.slice(caret)
    setText(next)
    setMentions((cur) => (cur.some((x) => x.id === m.id) ? cur : [...cur, m]))
    setQuery(null)
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(before.length, before.length)
    })
  }

  const submit = async () => {
    const body = text.trim()
    const ready = pending.filter((p) => p.done).map((p) => p.done!)
    if ((!body && !ready.length) || sending || uploading) return
    setSending(true)
    const ids = mentions.filter((m) => body.includes(`@${m.name}`)).map((m) => m.id)
    try {
      await onSend(body, ids, ready)
      setText('')
      setMentions([])
      setPending([])
    } catch {
      // Kept in the box to send again.
      setFailed(true)
    } finally {
      setSending(false)
    }
  }

  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setDragging(true)
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        setDragging(false)
        addFiles(e.dataTransfer.files)
      }}
      className={cn('relative border-t border-border px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 sm:px-5', dragging && 'bg-accent/10')}
    >
      <input ref={fileRef} type="file" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = '' }} />
      {pending.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {pending.map((p) => (
            <span key={p.id} className={cn('relative inline-flex max-w-[16rem] items-center gap-1.5 overflow-hidden rounded-md border px-2 py-1 text-xs', p.error ? 'border-status-error/50 text-status-error' : 'border-border bg-bg-tertiary text-text-primary')}>
              {!p.done && !p.error && <span className="absolute inset-y-0 left-0 bg-accent/20" style={{ width: `${Math.round(p.progress * 100)}%` }} />}
              <Paperclip className="relative h-3 w-3 shrink-0" />
              <span className="relative truncate" title={p.error ?? p.name}>{p.error ? `${p.name}: ${p.error}` : p.name}</span>
              <button type="button" aria-label={`Remove ${p.name}`} onClick={() => setPending((cur) => cur.filter((x) => x.id !== p.id))} className="relative text-text-tertiary hover:text-text-primary">
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {matches.length > 0 && (
        <div className="absolute bottom-full left-3 mb-1 w-64 rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
          {matches.map((m, i) => (
            <button
              key={m.id}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault()
                choose(m)
              }}
              className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm', i === pick ? 'bg-bg-hover text-text-primary' : 'text-text-secondary')}
            >
              <span className="flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-semibold text-black" style={{ background: m.color }}>
                {initials(m.name)}
              </span>
              {m.name}
            </button>
          ))}
        </div>
      )}
      <div className="flex items-end gap-2 rounded-xl border border-border bg-bg-tertiary px-3 py-2 focus-within:border-accent/50">
        <AttachMenu onComputer={() => fileRef.current?.click()} items={items} onItem={addItem} />
        <textarea
          ref={ref}
          value={text}
          rows={1}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files)
            if (files.length) {
              e.preventDefault()
              addFiles(files)
            }
          }}
          onKeyDown={(e) => {
            if (matches.length) {
              if (e.key === 'ArrowDown') { e.preventDefault(); setPick((p) => (p + 1) % matches.length); return }
              if (e.key === 'ArrowUp') { e.preventDefault(); setPick((p) => (p - 1 + matches.length) % matches.length); return }
              if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(matches[pick]); return }
              if (e.key === 'Escape') { setQuery(null); return }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
          style={{ height: `${Math.min(160, Math.max(22, text.split('\n').length * 20))}px` }}
          className="max-h-40 min-h-[22px] flex-1 resize-none bg-transparent text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none"
        />
        <button
          type="button"
          onClick={() => void submit()}
          disabled={(!text.trim() && !pending.some((p) => p.done)) || sending || uploading}
          className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-text-inverse disabled:opacity-40"
        >
          Send
        </button>
      </div>
      <p className="mt-1 text-[10px] text-text-tertiary">
        {failed ? <span className="text-status-error">Not sent: check the connection and press Enter again.</span> : uploading ? 'Uploading…' : 'Enter to send · Shift+Enter for a new line · @ to mention · drop or paste files'}
      </p>
    </div>
  )
}

function AttachMenu({ onComputer, items, onItem }: {
  onComputer: () => void
  items?: ChatTransport['items']
  onItem: (it: { id: string; name: string; asset_type: string }) => void
}) {
  const [open, setOpen] = React.useState(false)
  const [mode, setMode] = React.useState<'menu' | 'project'>('menu')
  const [q, setQ] = React.useState('')
  const [found, setFound] = React.useState<{ id: string; name: string; asset_type: string }[] | null>(null)
  const search = (v: string) => {
    setQ(v)
    if (items) void items(v).then(setFound).catch(() => setFound([]))
  }
  if (!items) {
    return (
      <button type="button" aria-label="Attach a file" title="Attach a file" onClick={onComputer} className="rounded p-0.5 text-text-tertiary hover:text-text-primary">
        <Paperclip className="h-4 w-4" />
      </button>
    )
  }
  return (
    <Popover.Root open={open} onOpenChange={(o) => { setOpen(o); if (o) { setMode('menu'); setQ(''); setFound(null) } }}>
      <Popover.Trigger asChild>
        <button type="button" aria-label="Attach" title="Attach" className="rounded p-0.5 text-text-tertiary hover:text-text-primary">
          <Paperclip className="h-4 w-4" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={8} className="z-[60] w-72 rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
          {mode === 'menu' ? (
            <>
              <button type="button" onClick={() => { setOpen(false); onComputer() }} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-text-primary hover:bg-bg-hover">
                <Upload className="h-4 w-4 text-text-tertiary" /> From this computer
              </button>
              <button type="button" onClick={() => { setMode('project'); search('') }} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-text-primary hover:bg-bg-hover">
                <FolderOpen className="h-4 w-4 text-text-tertiary" /> From the project
              </button>
            </>
          ) : (
            <>
              <input autoFocus value={q} onChange={(e) => search(e.target.value)} placeholder="Find in the project" className="mb-1 h-8 w-full rounded-md border border-border bg-bg-tertiary px-2 text-sm text-text-primary focus:outline-none" />
              <div className="max-h-64 overflow-y-auto">
                {found === null && <p className="px-2 py-1.5 text-xs text-text-tertiary">Loading…</p>}
                {found?.length === 0 && <p className="px-2 py-1.5 text-xs text-text-tertiary">Nothing found.</p>}
                {found?.map((it) => (
                  <button key={it.id} type="button" onClick={() => { onItem(it); setOpen(false) }} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-text-primary hover:bg-bg-hover">
                    <KindIcon kind={it.asset_type} />
                    <span className="min-w-0 flex-1 truncate">{it.name}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function KindIcon({ kind }: { kind: string }) {
  const c = 'h-4 w-4 shrink-0 text-text-tertiary'
  if (kind === 'video') return <Film className={c} />
  if (kind === 'audio') return <Music className={c} />
  if (kind === 'image' || kind === 'image_carousel') return <ImageIcon className={c} />
  return <FileText className={c} />
}

function Attachment({ a }: { a: ChatAttachment }) {
  if (a.type === 'moment') {
    return (
      <Link href={`/projects/${a.project_id}/assets/${a.asset_id}?t=${a.t}`} className="inline-flex max-w-sm items-center gap-2 rounded-lg border border-border bg-bg-tertiary px-3 py-2 text-sm text-text-primary hover:border-accent/50">
        <Clapperboard className="h-4 w-4 shrink-0 text-accent" />
        <span className="min-w-0">
          <span className="block truncate">{a.label || a.name}</span>
          <span className="block truncate text-[11px] text-text-tertiary">
            {a.tc && <span className="font-mono">{a.tc}</span>}
            {a.label ? ` · ${a.name}` : ''}
          </span>
        </span>
      </Link>
    )
  }
  if (a.type === 'asset') {
    return (
      <Link href={`/projects/${a.project_id}/assets/${a.asset_id}`} className="inline-flex max-w-xs items-center gap-2 rounded-lg border border-border bg-bg-tertiary px-3 py-2 text-sm text-text-primary hover:border-accent/50">
        <KindIcon kind={a.asset_type} />
        <span className="min-w-0 truncate">{a.name}</span>
      </Link>
    )
  }
  if (a.url && a.mime.startsWith('image/')) {
    return (
      <a href={a.url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border border-border">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={a.url} alt={a.name} className="max-h-64 max-w-[18rem] object-contain" />
      </a>
    )
  }
  if (a.url && a.mime.startsWith('audio/')) {
    return (
      <div className="w-72 rounded-lg border border-border bg-bg-tertiary p-2">
        <p className="mb-1 truncate text-xs text-text-secondary">{a.name}</p>
        <audio controls preload="none" src={a.url} className="h-8 w-full" />
      </div>
    )
  }
  if (a.url && a.mime.startsWith('video/')) {
    return (
      <video controls preload="metadata" src={a.url} className="max-h-64 max-w-[20rem] rounded-lg border border-border" />
    )
  }
  return (
    <a href={a.download ?? undefined} className="inline-flex max-w-xs items-center gap-2 rounded-lg border border-border bg-bg-tertiary px-3 py-2 text-sm text-text-primary hover:border-accent/50">
      <FileText className="h-4 w-4 shrink-0 text-text-tertiary" />
      <span className="min-w-0 flex-1 truncate">{a.name}</span>
      <span className="shrink-0 text-[11px] text-text-tertiary">{fileSize(a.size)}</span>
    </a>
  )
}

/** A thread beside the chat: the message that started it, its replies, and a
 *  box to reply in (fork). */
function Thread({ id, channel, me, transport, onClose }: {
  id: string
  channel: ChatChannelInfo
  me: string
  transport: ChatTransport
  onClose: () => void
}) {
  const [parent, setParent] = React.useState<ChatMessage | null>(null)
  const [replies, setReplies] = React.useState<ChatMessage[]>([])
  const [error, setError] = React.useState(false)
  const [editing, setEditing] = React.useState<string | null>(null)
  const listRef = React.useRef<HTMLDivElement>(null)
  const down = () => requestAnimationFrame(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  })
  React.useEffect(() => {
    let live = true
    transport.thread?.(id)
      .then((r) => {
        if (!live) return
        setParent(r.parent)
        setReplies(r.replies)
        down()
      })
      .catch(() => live && setError(true))
    return () => {
      live = false
    }
  }, [id, transport])
  const root = parent?.id ?? id
  React.useEffect(
    () =>
      onChatEvent((e) => {
        if (e.channel_id !== channel.id || (e.kind !== 'message' && e.kind !== 'edit')) return
        const m = e.message
        if (m.id === root) setParent(m)
        else if (m.thread_id === root) {
          setReplies((cur) => (cur.some((x) => x.id === m.id) ? cur.map((x) => (x.id === m.id ? m : x)) : e.kind === 'message' ? [...cur, m] : cur))
          if (e.kind === 'message') down()
        }
      }),
    [channel.id, root],
  )
  const row = (m: ChatMessage, inThread: boolean) => (
    <Message
      key={m.id}
      m={m}
      me={me}
      grouped={false}
      editing={editing === m.id}
      members={channel.members}
      inThread={inThread}
      onEdit={() => setEditing(m.id)}
      onCancel={() => setEditing(null)}
      onSave={async (body) => {
        await transport.edit(m.id, body)
        setEditing(null)
      }}
      onDelete={() => {
        if (window.confirm('Delete this message?')) void transport.remove(m.id)
      }}
      onReact={(emoji, on) => void transport.react(m.id, emoji, on)}
      onPin={transport.pin ? (on) => void transport.pin?.(m.id, on) : undefined}
    />
  )
  return (
    <div className="absolute inset-y-0 right-0 z-20 flex w-full flex-col border-l border-border bg-bg-primary shadow-2xl sm:w-[min(26rem,70%)]">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        <MessageSquare className="h-4 w-4 text-text-tertiary" />
        <p className="flex-1 text-sm font-semibold text-text-primary">Thread</p>
        <button type="button" aria-label="Close thread" onClick={onClose} className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {error && <p className="py-6 text-center text-sm text-status-error">Couldn&apos;t open this thread</p>}
        {!parent && !error && <p className="py-6 text-center text-sm text-text-tertiary">Loading…</p>}
        {parent && row(parent, true)}
        {parent && (
          <div className="my-2 flex items-center gap-3 text-[11px] text-text-tertiary">
            <span className="h-px flex-1 bg-border" />
            {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
            <span className="h-px flex-1 bg-border" />
          </div>
        )}
        {replies.map((m) => row(m, true))}
      </div>
      <Composer
        placeholder="Reply…"
        members={channel.members.filter((x) => x.who !== me && !x.guest)}
        onSend={async (body, mentions, attachments) => {
          const m = await transport.send(body, mentions, attachments, root)
          setReplies((cur) => (cur.some((x) => x.id === m.id) ? cur : [...cur, m]))
          down()
        }}
        onTyping={() => void transport.typing()}
        upload={transport.upload}
      />
    </div>
  )
}
