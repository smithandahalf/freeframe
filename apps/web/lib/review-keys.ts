/**
 * What ↑ / ↓ mean on the review page (fork), decided in one place for its
 * one keyboard listener:
 *
 *  - Comments, Fields: the previous / next file (as before).
 *  - Transcript, Cues, VFX: the previous / next line, cue or shot in that
 *    panel. Never another file, even with nothing to step to.
 *  - Option (Mac) / Alt + ↑ / ↓: the previous / next file, whatever panel.
 *  - Nothing in comparison mode, or while typing, choosing from a list or
 *    menu, or in a dialog: those keep their arrows.
 * ← / → (frames) and Space (play) are the player's, unchanged.
 */

export type ReviewTab = 'comments' | 'fields' | 'transcript' | 'cues' | 'vfx'
export type ArrowAction = { kind: 'file'; dir: 1 | -1 } | { kind: 'panel'; dir: 1 | -1 } | null

const KEEPS_ARROWS =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="menubar"], [role="listbox"], [role="combobox"], [role="slider"], [role="spinbutton"], [role="tree"], [role="grid"], [role="radiogroup"]'

/** Whether the focused element uses the arrow keys itself. */
export function keepsArrows(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false
  const el = target as HTMLElement
  if (el.isContentEditable) return true
  return el.closest(KEEPS_ARROWS) !== null
}

export const EDITORIAL_TABS: readonly ReviewTab[] = ['transcript', 'cues', 'vfx']

export function reviewArrow(
  e: Pick<KeyboardEvent, 'key' | 'altKey' | 'metaKey' | 'ctrlKey' | 'target'>,
  opts: { tab: ReviewTab; compare: boolean },
): ArrowAction {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return null
  if (opts.compare || keepsArrows(e.target)) return null
  const dir = e.key === 'ArrowDown' ? 1 : -1
  if (e.altKey) return e.metaKey || e.ctrlKey ? null : { kind: 'file', dir }
  if (EDITORIAL_TABS.includes(opts.tab)) return e.metaKey || e.ctrlKey ? null : { kind: 'panel', dir }
  return { kind: 'file', dir }
}
