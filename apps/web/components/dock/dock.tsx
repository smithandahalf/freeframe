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
import { api } from '@/lib/api'
import { useChatChannels } from '@/lib/chat'
import { cn } from '@/lib/utils'
import { ViewButtons } from '@/components/dock/view-buttons'
import { KEY, LAUNCH, load, setCorner, type DockState, type Name, type Rect } from '@/lib/dock-state'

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

type Corner = 'se' | 'sw' | 'ne' | 'nw' | 'n' | 's' | 'e' | 'w'
type Kind = 'move' | Corner

/** Sized from any corner or edge: the opposite side stays put (fork). */
function resized(r: Rect, c: Corner, dx: number, dy: number): Rect {
  const W = window.innerWidth
  const H = window.innerHeight
  const minW = 320
  const minH = 300
  let { x, y, w, h } = r
  if (c.includes('e')) w = Math.min(W - x - 8, Math.max(minW, r.w + dx))
  else if (c.includes('w')) {
    w = Math.max(minW, Math.min(r.x + r.w - 8, r.w - dx))
    x = r.x + r.w - w
  }
  if (c.includes('s')) h = Math.min(H - y - 8, Math.max(minH, r.h + dy))
  else if (c.includes('n')) {
    h = Math.max(minH, Math.min(r.y + r.h - 8, r.h - dy))
    y = r.y + r.h - h
  }
  return { x, y, w, h }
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
  // Opened from inside a project, chat goes to that project's own
  // conversation (fork); anywhere else, to the last one open.
  const projectId = /^\/projects\/([^/]+)/.exec(pathname)?.[1]
  const openChat = (patch: Partial<DockState>) => {
    setChat(patch)
    if (!projectId) return
    api
      .get<{ id: string }>(`/projects/${projectId}/chat`)
      .then((r) => setChat({ chat: r.id }))
      .catch(() => {})
  }
  // What sits in the corner, for pages that keep it clear (lib/dock-state).
  const cornerTabs = !chat || !sfx ? 0 : Number(!onChatPage && chat.mode === 'closed') + Number(!onSfxPage && sfx.mode === 'closed')
  const cornerMini = (!!chat && !onChatPage && chat.mode === 'mini') || (!!sfx && !onSfxPage && sfx.mode === 'mini')
  React.useEffect(() => {
    setCorner({ tabs: cornerTabs, mini: cornerMini })
  }, [cornerTabs, cornerMini])
  React.useEffect(() => () => setCorner({ tabs: 0, mini: false }), [])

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
        <div
          data-testid="dock-launchers"
          className="pointer-events-auto absolute flex"
          style={{ right: LAUNCH.right, bottom: LAUNCH.bottom, gap: LAUNCH.gap }}
        >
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
                ;(t.n === 'chat' ? openChat : setSfx)({ mode: 'window', rect })
              }}
              onClick={() => {
                // A drag already opened it as a window: the click that ends it does nothing.
                const dragged = tabDrag.current?.moved
                tabDrag.current = null
                if (!dragged) (t.n === 'chat' ? openChat : setSfx)({ mode: 'mini' })
              }}
              aria-label={t.label}
              data-dock={t.n}
              // Round, just the icon (fork): the name opens out on hover, so
              // the tabs cover less of the page under them.
              className="group relative inline-flex h-9 min-w-[2.25rem] items-center justify-center rounded-full border border-border bg-bg-elevated/95 px-2.5 text-xs font-medium text-text-primary shadow-lg backdrop-blur transition-[padding] hover:bg-bg-hover hover:px-3 focus-visible:px-3"
            >
              {t.icon}
              <span className="max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-150 group-hover:ml-1.5 group-hover:max-w-[6rem] group-hover:opacity-100 group-focus-visible:ml-1.5 group-focus-visible:max-w-[6rem] group-focus-visible:opacity-100">
                {t.label}
              </span>
              {t.badge && <span className="absolute -right-1 -top-1 flex">{t.badge}</span>}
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
  const drag = React.useRef<{ kind: Kind; x: number; y: number; start: Rect } | null>(null)
  // The size/place being dragged to, read when the drag ends (state from the
  // last render could be a step behind, and the window would jump back).
  const latest = React.useRef<Rect | null>(null)

  const box = React.useRef<HTMLDivElement>(null)
  const begin = (kind: Kind, e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    let start = live
    if (!isWindow) {
      // Dragging the corner pop-up by its title pulls it out into a window,
      // the same size, that follows the pointer.
      // Moving or sizing the pop-up makes it a window, from where it is.
      if (!box.current) return
      const r = box.current.getBoundingClientRect()
      start = { x: r.left, y: r.top, w: r.width, h: r.height }
      latest.current = start
      setRect(start)
      onChange({ mode: 'window', rect: start })
    }
    if (!start) return
    // No text selection while dragging: sweeping across the page would
    // highlight everything the pointer passes over.
    e.preventDefault()
    window.getSelection()?.removeAllRanges()
    document.documentElement.style.userSelect = 'none'
    document.documentElement.style.setProperty('-webkit-user-select', 'none')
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
    const next = d.kind === 'move' ? fit({ ...d.start, x: d.start.x + dx, y: d.start.y + dy }) : resized(d.start, d.kind, dx, dy)
    latest.current = next
    setRect(next)
  }
  function end() {
    if (drag.current) {
      document.documentElement.style.userSelect = ''
      document.documentElement.style.removeProperty('-webkit-user-select')
    }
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
      {
        // Grab any edge or corner (the window's rounded corners clip a
        // little, so the corners reach in further than the edges).
        (['n', 's', 'e', 'w', 'se', 'sw', 'ne', 'nw'] as const).map((c) => (
          <div
            key={c}
            aria-hidden
            onPointerDown={(e) => begin(c, e)}
            onPointerMove={moving}
            onPointerUp={end}
            onPointerCancel={end}
            onLostPointerCapture={end}
            className={cn(
              'absolute z-20',
              c.length === 2 && 'h-5 w-5',
              c === 'se' && 'bottom-0 right-0 cursor-nwse-resize',
              c === 'nw' && 'left-0 top-0 cursor-nwse-resize',
              c === 'ne' && 'right-0 top-0 cursor-nesw-resize',
              c === 'sw' && 'bottom-0 left-0 cursor-nesw-resize',
              c === 'n' && 'inset-x-5 top-0 h-1.5 cursor-ns-resize',
              c === 's' && 'inset-x-5 bottom-0 h-1.5 cursor-ns-resize',
              c === 'e' && 'inset-y-5 right-0 w-1.5 cursor-ew-resize',
              c === 'w' && 'inset-y-5 left-0 w-1.5 cursor-ew-resize',
            )}
            // Only the bottom-right corner shows the grip.
            style={c === 'se' ? { background: 'linear-gradient(135deg, transparent 50%, rgba(255,255,255,0.25) 50%)' } : undefined}
          />
        ))}
    </div>
  )
}
