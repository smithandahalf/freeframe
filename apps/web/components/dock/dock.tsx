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
import { AudioLines, MessagesSquare } from 'lucide-react'
import { ChatPanel } from '@/components/chat/chat-panel'
import { SfxPanel } from '@/components/sfx/sfx-panel'
import { useChatChannels } from '@/lib/chat'
import { cn } from '@/lib/utils'
import { ViewButtons } from '@/components/dock/view-buttons'
import { KEY, load, type DockState, type Name, type Rect } from '@/lib/dock-state'

const MINI = { chat: { w: 360, h: 520 }, sfx: { w: 420, h: 560 } }

function useDock(n: Name) {
  const [state, setState] = React.useState<DockState | null>(null)
  // Read after the first render: the server knows nothing of this browser.
  React.useEffect(() => {
    const t = setTimeout(() => setState(load(n)), 0)
    const onDock = (e: Event) => {
      if ((e as CustomEvent).detail === n) setState(load(n))
    }
    window.addEventListener('ff-dock', onDock)
    return () => {
      clearTimeout(t)
      window.removeEventListener('ff-dock', onDock)
    }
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
  const tabDrag = React.useRef<{ x: number; y: number; moved: boolean } | null>(null)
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
              title="Click to open in the corner, or drag it out into a window"
              onPointerDown={(e) => {
                tabDrag.current = { x: e.clientX, y: e.clientY, moved: false }
              }}
              onPointerMove={(e) => {
                const d = tabDrag.current
                if (d && e.buttons && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) d.moved = true
              }}
              onPointerUp={(e) => {
                const d = tabDrag.current
                if (!d?.moved) return
                const m = MINI[t.n]
                const rect = fit({ x: e.clientX - m.w / 2, y: e.clientY - 16, w: m.w, h: m.h })
                ;(t.n === 'chat' ? setChat : setSfx)({ mode: 'window', rect })
              }}
              onClick={() => {
                // A drag already opened it as a window: the click that ends it does nothing.
                const dragged = tabDrag.current?.moved
                tabDrag.current = null
                if (!dragged) (t.n === 'chat' ? setChat : setSfx)({ mode: 'mini' })
              }}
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
  // The size/place being dragged to, read when the drag ends (state from the
  // last render could be a step behind, and the window would jump back).
  const latest = React.useRef<Rect | null>(null)

  const box = React.useRef<HTMLDivElement>(null)
  const begin = (kind: 'move' | 'size', e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    let start = live
    if (!isWindow) {
      // Dragging the corner pop-up by its title pulls it out into a window,
      // the same size, that follows the pointer.
      if (kind !== 'move' || !box.current) return
      const r = box.current.getBoundingClientRect()
      start = { x: r.left, y: r.top, w: r.width, h: r.height }
      latest.current = start
      setRect(start)
      onChange({ mode: 'window', rect: start })
    }
    if (!start) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { kind, x: e.clientX, y: e.clientY, start }
  }
  const moving = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    // The button was let go somewhere we didn't hear about: stop, don't follow.
    if (e.buttons === 0) {
      end()
      return
    }
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    const next = fit(d.kind === 'move' ? { ...d.start, x: d.start.x + dx, y: d.start.y + dy } : { ...d.start, w: d.start.w + dx, h: d.start.h + dy })
    latest.current = next
    setRect(next)
  }
  function end() {
    if (drag.current && latest.current) onChange({ rect: latest.current })
    drag.current = null
    latest.current = null
    setRect(null)
  }

  // A pop-up sits in the corner; a second one sits to its left.
  const style: React.CSSProperties = isWindow && live
    ? { left: live.x, top: live.y, width: live.w, height: live.h }
    : { right: 16 + slot * (MINI.chat.w + 12), bottom: 12, width: mini.w, height: `min(${mini.h}px, calc(100vh - 80px))` }

  return (
    <div
      ref={box}
      role="dialog"
      aria-label={title}
      style={style}
      className="pointer-events-auto absolute flex flex-col overflow-hidden rounded-xl border border-border bg-bg-primary shadow-2xl ring-1 ring-black/40"
    >
      <div
        onPointerDown={(e) => begin('move', e)}
        onPointerMove={moving}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onDoubleClick={() => onChange({ mode: isWindow ? 'mini' : 'window' })}
        className="flex shrink-0 cursor-move select-none items-center gap-1.5 border-b border-border bg-bg-secondary px-2.5 py-1.5"
      >
        <span className="text-text-tertiary">{icon}</span>
        <span className="flex-1 truncate text-xs font-semibold text-text-primary">{title}</span>
        <ViewButtons
          view={isWindow ? 'window' : 'mini'}
          onView={(v) => {
            if (v === 'full') {
              onChange({ mode: 'closed' })
              router.push(fullHref)
            } else onChange({ mode: v })
          }}
          onHide={() => onChange({ mode: 'closed' })}
        />
      </div>
      <div className="relative min-h-0 flex-1">{children}</div>
      {isWindow && (
        <div
          aria-hidden
          onPointerDown={(e) => begin('size', e)}
          onPointerMove={moving}
          onPointerUp={end}
          onPointerCancel={end}
          onLostPointerCapture={end}
          className="absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize"
          style={{ background: 'linear-gradient(135deg, transparent 50%, rgba(255,255,255,0.25) 50%)' }}
        />
      )}
    </div>
  )
}
