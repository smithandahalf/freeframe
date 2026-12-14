'use client'

/** A chat channel for an outside person (fork): someone without an account,
 *  let into one channel by an invite link. They type their name once; this
 *  browser keeps the key the server gives them. */
import * as React from 'react'
import { Hash, Lock } from 'lucide-react'
import { API_URL } from '@/lib/auth-transport'
import { keepStream, streamUrl, emitChatEvent, uploadWithProgress, type ChatChannelInfo, type ChatEvent } from '@/lib/chat'
import { ChatView, type ChatTransport } from '@/components/chat/chat-view'

const KEY = (token: string) => `ff-chat-guest:${token}`

function readCred(token: string): string | null {
  try {
    return window.localStorage.getItem(KEY(token))
  } catch {
    return null
  }
}

async function call<T>(token: string, path: string, cred: string | null, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`${API_URL}/chat/guest/${encodeURIComponent(token)}${path}`, {
    method: init?.method ?? 'GET',
    headers: {
      ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cred ? { 'X-Chat-Guest': cred } : {}),
    },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  if (!res.ok) {
    let detail = 'Something went wrong'
    try {
      detail = (await res.json()).detail ?? detail
    } catch {
      // not JSON
    }
    throw new Error(detail)
  }
  return (res.status === 204 ? undefined : await res.json()) as T
}

export default function GuestChatPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = React.use(params)
  const [cred, setCred] = React.useState<string | null>(null)
  const [ready, setReady] = React.useState(false)
  const [info, setInfo] = React.useState<(ChatChannelInfo & { me: { who: string; name: string } | null }) | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    const c = readCred(token)
    call<ChatChannelInfo & { me: { who: string; name: string } | null }>(token, '', c)
      .then((r) => {
        setInfo(r)
        setCred(r.me ? c : null)
        setReady(true)
      })
      .catch((e: Error) => {
        setError(e.message)
        setReady(true)
      })
  }, [token])

  // Live: this channel's stream, with this browser's key.
  React.useEffect(() => {
    if (!cred) return
    return keepStream(
      async () => streamUrl(`/chat/guest/${encodeURIComponent(token)}/stream`, { g: cred }),
      (e: ChatEvent) => emitChatEvent(e),
      () => {
        // Back after a drop: reload the channel (and so its messages).
        void call<ChatChannelInfo & { me: { who: string; name: string } | null }>(token, '', cred).then(setInfo)
      },
    )
  }, [cred, token])

  const transport = React.useMemo<ChatTransport | null>(
    () =>
      cred
        ? {
            load: (before) => call(token, `/messages${before ? `?before=${before}` : ''}`, cred),
            send: (body, mentions, attachments) => call(token, '/messages', cred, { method: 'POST', body: { body, mentions, attachments } }),
            upload: (file, onProgress) =>
              uploadWithProgress(`${API_URL}/chat/guest/${encodeURIComponent(token)}/files`, file, { 'X-Chat-Guest': cred }, onProgress),
            edit: (id, body) => call(token, `/messages/${id}`, cred, { method: 'PATCH', body: { body } }),
            remove: (id) => call(token, `/messages/${id}`, cred, { method: 'DELETE' }),
            react: (id, emoji, on) =>
              on
                ? call(token, `/messages/${id}/reactions`, cred, { method: 'POST', body: { emoji } })
                : call(token, `/messages/${id}/reactions?emoji=${encodeURIComponent(emoji)}`, cred, { method: 'DELETE' }),
            typing: () => call(token, '/typing', cred, { method: 'POST' }),
          }
        : null,
    [cred, token],
  )

  if (!ready) return <div className="flex h-dvh items-center justify-center bg-bg-primary text-sm text-text-tertiary">Loading…</div>
  if (error || !info) {
    return (
      <div className="flex h-dvh items-center justify-center bg-bg-primary p-6 text-center text-sm text-text-secondary">
        <div>
          <Lock className="mx-auto mb-2 h-6 w-6 text-text-tertiary" />
          {error ?? 'This chat link has been turned off.'}
        </div>
      </div>
    )
  }

  if (!cred || !transport || !info.me) {
    return <Join token={token} info={info} onJoined={(c) => {
      try {
        window.localStorage.setItem(KEY(token), c)
      } catch {
        // kept for this visit only
      }
      void call<ChatChannelInfo & { me: { who: string; name: string } | null }>(token, '', c).then((r) => {
        setInfo(r)
        setCred(c)
      })
    }} />
  }

  return (
    <div className="h-dvh bg-bg-primary">
      <ChatView
        channel={info}
        me={info.me.who}
        transport={transport}
        header={
          <div className="flex items-center gap-2 border-b border-border px-3 py-2.5 sm:px-5">
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1 truncate text-sm font-semibold text-text-primary">
                <Hash className="h-4 w-4 text-text-tertiary" /> {info.name}
                <span className="ml-1 truncate text-xs font-normal text-text-tertiary">· {info.project_name}</span>
              </p>
              <p className="truncate text-xs text-text-tertiary">You&apos;re here as {info.me.name} (guest) · {info.members.length} people</p>
            </div>
          </div>
        }
      />
    </div>
  )
}

function Join({ token, info, onJoined }: { token: string; info: ChatChannelInfo; onJoined: (cred: string) => void }) {
  const [name, setName] = React.useState('')
  const [email, setEmail] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  return (
    <div className="flex h-dvh items-center justify-center bg-bg-primary p-4">
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (!name.trim()) return
          setBusy(true)
          setError(null)
          try {
            const r = await call<{ credential: string }>(token, '/join', null, { method: 'POST', body: { name, email } })
            onJoined(r.credential)
          } catch (err) {
            setError(err instanceof Error ? err.message : "Couldn't join")
            setBusy(false)
          }
        }}
        className="w-full max-w-sm rounded-xl border border-border bg-bg-secondary p-5"
      >
        <p className="text-xs text-text-tertiary">{info.project_name}</p>
        <h1 className="mt-0.5 flex items-center gap-1 text-lg font-semibold text-text-primary">
          <Hash className="h-5 w-5 text-text-tertiary" /> {info.name}
        </h1>
        <p className="mt-2 text-sm text-text-secondary">You&apos;ve been invited to this chat. What should people call you?</p>
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" className="mt-3 h-9 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary focus:outline-none" />
        <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" placeholder="Email (optional)" className="mt-2 h-9 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary focus:outline-none" />
        {error && <p className="mt-2 text-xs text-status-error">{error}</p>}
        <button type="submit" disabled={busy || !name.trim()} className="mt-3 w-full rounded-md bg-accent py-2 text-sm font-medium text-text-inverse disabled:opacity-40">
          {busy ? 'Joining…' : 'Join the chat'}
        </button>
        <p className="mt-2 text-[11px] text-text-tertiary">You&apos;ll only see this channel. This browser remembers you.</p>
      </form>
    </div>
  )
}
