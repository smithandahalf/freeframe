'use client'

/**
 * The dock (fork): Chat and Sound effects from any page, without leaving it.
 *
 * Each sits as a tab in the bottom-right corner. Open, it's a small pop-up in
 * the corner (quick search, a quick reply), or a window you can move and
 * resize, or the full page. This browser remembers which and where.
 * Not on phones, where the tab bar takes you to the full pages.
 */
import * as React from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { AudioLines, ChevronDown, Maximize2, MessagesSquare, PictureInPicture2, X } from 'lucide-react'
import { ChatPanel } from '@/components/chat/chat-panel'
import { SfxPanel } from '@/components/sfx/sfx-panel'
import { useChatChannels } from '@/lib/chat'
import { cn } from '@/lib/utils'

type Mode = 'closed' | 'mini' | 'window'
type Rect = { x: number; y: number; w: number; h: number }
type DockState = { mode: Mode; rect: Rect; chat?: string | null }
type Name = 'chat' | 'sfx'

const MINI = { chat: { w: 360, h: 520 }, sfx: { w: 420, h: 560 } }
const KEY = (n: Name) => `ff-dock:${n}`

function load(n: Name): DockState {
  const fallback: DockState = { mode: 'closed', rect: { x: -1, y: -1, w: n === 'chat' ? 560 : 760, h: 620 } }
  try {
    const raw = window.localStorage.getItem(KEY(n))
    return raw ? { ...fallback, ...(JSON.parse(raw) as DockState) } : fallback
  } catch {
    return fallback
  }
}

function useDock(n: Name) {
  const [state, setState] = React.useState<DockState | null>(null)
  // Read after the first render: the server knows nothing of this browser.
  React.useEffect(() => {
    const t = setTimeout(() => setState(load(n)), 0)
    return () => clearTimeout(t)
  }, [n])
  const update = React.useCallback(
    (patch: Partial<DockState>) =>
      setState((cur) => {
        const next = { ...(cur ?? load(n)), ...patch }
        try {
          window.localStorage.setItem(KEY(n), JSON.stringify(next))
        } catch {
          // not kept
        }
        return next
      }),
    [n],
  )
  return [state, update] as const
}

/** Keep a window on screen. */
function fit(r: Rect): Rect {
  const W = window.innerWidth
  const H = window.innerHeight
  const w = Math.min(Math.max(320, r.w), W - 16)
  const h = Math.min(Math.max(300, r.h), H - 16)
  const x = r.x < 0 ? W - w - 24 : Math.min(Math.max(8, r.x), W - w - 8)
  const y = r.y < 0 ? H - h - 72 : Math.min(Math.max(8, r.y), H - h - 8)
  return { x, y, w, h }
}

export function Dock() {
  const pathname = usePathname() ?? ''
  const [chat, setChat] = useDock('chat')
  const [sfx, setSfx] = useDock('sfx')
  const { unread, mentions } = useChatChannels()
  // Its own full page is open: no need for it here too.
  const onChatPage = pathname.startsWith('/chat')
  const onSfxPage = pathname.startsWith('/sfx')
  if (!chat || !sfx) return null

  const tabs: { n: Name; label: string; icon: React.ReactNode; badge?: React.ReactNode; state: DockState }[] = []
  if (!onChatPage && chat.mode === 'closed') {
    tabs.push({
      n: 'chat', label: 'Chat', icon: <MessagesSquare className="h-4 w-4" />, state: chat,
      badge: mentions > 0 ? (
        <span className="min-w-[16px] rounded-full bg-status-error px-1 text-center text-[10px] font-bold leading-4 text-white">{mentions}</span>
      ) : unread > 0 ? <span className="h-2 w-2 rounded-full bg-accent" /> : null,
    })
  }
  if (!onSfxPage && sfx.mode === 'closed') tabs.push({ n: 'sfx', label: 'Sounds', icon: <AudioLines className="h-4 w-4" />, state: sfx })

  return (
    <div className="pointer-events-none fixed inset-0 z-40 hidden md:block print:hidden">
      {tabs.length > 0 && (
        <div className="pointer-events-auto absolute bottom-3 right-4 flex gap-1.5">
          {tabs.map((t) => (
            <button
              key={t.n}
              type="button"
              onClick={() => (t.n === 'chat' ? setChat : setSfx)({ mode: 'mini' })}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-bg-elevated/95 px-3 py-1.5 text-xs font-medium text-text-primary shadow-lg backdrop-blur hover:bg-bg-hover"
            >
              {t.icon} {t.label} {t.badge}
            </button>
          ))}
        </div>
      )}
      {!onChatPage && chat.mode !== 'closed' && (
        <Panel
          title="Chat"
          icon={<MessagesSquare className="h-3.5 w-3.5" />}
          state={chat}
          mini={MINI.chat}
          slot={0}
          onChange={setChat}
          fullHref={chat.chat ? `/chat?c=${chat.chat}` : '/chat'}
        >
          <ChatPanel compact current={chat.chat ?? null} onOpen={(id) => setChat({ chat: id })} />
        </Panel>
      )}
      {!onSfxPage && sfx.mode !== 'closed' && (
        <Panel
          title="Sound effects"
          icon={<AudioLines className="h-3.5 w-3.5" />}
          state={sfx}
          mini={MINI.sfx}
          slot={!onChatPage && chat.mode === 'mini' ? 1 : 0}
          onChange={setSfx}
          fullHref="/sfx"
        >
          <SfxPanel compact />
        </Panel>
      )}
    </div>
  )
}

function Panel({
  title, icon, state, mini, slot, onChange, fullHref, children,
}: {
  title: string
  icon: React.ReactNode
  state: DockState
  mini: { w: number; h: number }
  /** Pop-ups side by side in the corner: which place this one takes. */
  slot: number
  onChange: (p: Partial<DockState>) => void
  fullHref: string
  children: React.ReactNode
}) {
  const router = useRouter()
  const isWindow = state.mode === 'window'
  const [rect, setRect] = React.useState<Rect | null>(null)
  const live = rect ?? (isWindow ? fit(state.rect) : null)
  const drag = React.useRef<{ kind: 'move' | 'size'; x: number; y: number; start: Rect } | null>(null)

  const begin = (kind: 'move' | 'size') => (e: React.PointerEvent) => {
    if (!isWindow || !live) return
    if ((e.target as HTMLElement).closest('button')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { kind, x: e.clientX, y: e.clientY, start: live }
  }
  const moving = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    setRect(fit(d.kind === 'move' ? { ...d.start, x: d.start.x + dx, y: d.start.y + dy } : { ...d.start, w: d.start.w + dx, h: d.start.h + dy }))
  }
  const end = () => {
    if (drag.current && rect) onChange({ rect })
    drag.current = null
    setRect(null)
  }

  // A pop-up sits in the corner; a second one sits to its left.
  const style: React.CSSProperties = isWindow && live
    ? { left: live.x, top: live.y, width: live.w, height: live.h }
    : { right: 16 + slot * (MINI.chat.w + 12), bottom: 12, width: mini.w, height: `min(${mini.h}px, calc(100vh - 80px))` }

  return (
    <div
      role="dialog"
      aria-label={title}
      style={style}
      className="pointer-events-auto absolute flex flex-col overflow-hidden rounded-xl border border-border bg-bg-primary shadow-2xl ring-1 ring-black/40"
    >
      <div
        onPointerDown={begin('move')}
        onPointerMove={moving}
        onPointerUp={end}
        onDoubleClick={() => onChange({ mode: isWindow ? 'mini' : 'window' })}
        className={cn('flex shrink-0 items-center gap-1.5 border-b border-border bg-bg-secondary px-2.5 py-1.5', isWindow && 'cursor-move select-none')}
      >
        <span className="text-text-tertiary">{icon}</span>
        <span className="flex-1 truncate text-xs font-semibold text-text-primary">{title}</span>
        <button
          type="button"
          title={isWindow ? 'Back to the corner' : 'Window you can move and resize'}
          aria-label={isWindow ? 'Back to the corner' : 'Pop out to a window'}
          onClick={() => onChange({ mode: isWindow ? 'mini' : 'window' })}
          className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
        >
          <PictureInPicture2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Full page"
          aria-label="Full page"
          onClick={() => {
            onChange({ mode: 'closed' })
            router.push(fullHref)
          }}
          className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Minimise to the corner"
          aria-label="Minimise"
          onClick={() => onChange({ mode: 'closed' })}
          className="rounded p-1 text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
        >
          {isWindow ? <X className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>
      <div className="relative min-h-0 flex-1">{children}</div>
      {isWindow && (
        <div
          aria-hidden
          onPointerDown={begin('size')}
          onPointerMove={moving}
          onPointerUp={end}
          className="absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize"
          style={{ background: 'linear-gradient(135deg, transparent 50%, rgba(255,255,255,0.25) 50%)' }}
        />
      )}
    </div>
  )
}
