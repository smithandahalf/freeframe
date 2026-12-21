/** Where Chat and Sound effects sit in the corner dock (fork), per browser. */
export type Mode = 'closed' | 'mini' | 'window'
export type Rect = { x: number; y: number; w: number; h: number }
export type DockState = { mode: Mode; rect: Rect; chat?: string | null }
export type Name = 'chat' | 'sfx'

export const KEY = (n: Name) => `ff-dock:${n}`

export function load(n: Name): DockState {
  const fallback: DockState = { mode: 'closed', rect: { x: -1, y: -1, w: n === 'chat' ? 560 : 760, h: 620 } }
  try {
    const raw = window.localStorage.getItem(KEY(n))
    return raw ? { ...fallback, ...(JSON.parse(raw) as DockState) } : fallback
  } catch {
    return fallback
  }
}

/** Put Chat or Sounds into the corner from its full page (fork): the page's
 *  "Dock" button. The dock picks it up from here. */
export function dockFromPage(n: Name, patch: Partial<DockState> = {}) {
  const next = { ...load(n), mode: 'mini' as Mode, ...patch }
  try {
    window.localStorage.setItem(KEY(n), JSON.stringify(next))
  } catch {
    // not kept
  }
  window.dispatchEvent(new CustomEvent('ff-dock', { detail: n }))
}


/** The corner buttons' place (fork): fixed to the window's bottom-right, the
 *  same on every page. Pages that have controls in that corner make room for
 *  them from these numbers rather than the buttons moving. */
export const LAUNCH = { right: 16, bottom: 12, size: 36, gap: 6 } as const

/** What the dock has in the corner right now: how many round buttons, and
 *  whether a pop-up sits there. */
export type CornerUse = { tabs: number; mini: boolean }

const NONE: CornerUse = { tabs: 0, mini: false }
let corner: CornerUse = NONE
const listeners = new Set<() => void>()

export function setCorner(next: CornerUse) {
  if (next.tabs === corner.tabs && next.mini === corner.mini) return
  corner = next.tabs === 0 && !next.mini ? NONE : next
  listeners.forEach((f) => f())
}
export function subscribeCorner(f: () => void) {
  listeners.add(f)
  return () => {
    listeners.delete(f)
  }
}
export const getCorner = () => corner
export const getCornerServer = () => NONE

/** Width to keep clear at the bottom-right for the buttons, from the
 *  window's right edge, with a little air on their left (0: none shown). */
export function cornerWidth(c: CornerUse): number {
  if (c.tabs === 0) return 0
  return LAUNCH.right + c.tabs * LAUNCH.size + (c.tabs - 1) * LAUNCH.gap + 12
}

/** Height of a strip that holds the buttons with the same air above as
 *  below them. */
export const CORNER_STRIP = LAUNCH.bottom * 2 + LAUNCH.size

/** A bottom row's right padding: its usual 1rem, or the room the corner
 *  buttons take (from the window's edge, with air) where a page sets
 *  --ff-corner-w. Only for rows that reach the window's right edge there. */
export const CLEAR_CORNER_VALUE = 'max(1rem, var(--ff-corner-w, 0px))'
export const CLEAR_CORNER = { paddingRight: CLEAR_CORNER_VALUE } as const
