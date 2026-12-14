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

