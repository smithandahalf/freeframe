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


/** Open Chat or Sounds in the corner from a menu (fork: the Review viewer's
 *  More, where the corner tabs would cover the comment composer). The dock
 *  opens it as its own tab would, Chat on this project's conversation. */
export function openDock(n: Name) {
  window.dispatchEvent(new CustomEvent('ff-dock-open', { detail: n }))
}

/** Pages where the corner tabs stay out of the way (fork): the asset
 *  viewer, whose sidebar ends in the comment composer and its controls, in
 *  that corner. Chat and Sounds open from its More menu instead. */
export function tabsHiddenOn(pathname: string): boolean {
  return /^\/projects\/[^/]+\/assets\/[^/]+\/?$/.test(pathname)
}
