/**
 * The FreeFrame Mac app (fork, apps/mac): the site inside a native window.
 * When the page runs there, dragging a sound hands the app a real file to
 * drag, so it drops into Avid like one from Finder.
 */
import { fileHref, fileName, macRoot, type SfxItem } from '@/lib/sfx'

type Bridge = { postMessage: (m: unknown) => void }

function bridge(): Bridge | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { webkit?: { messageHandlers?: { freeframe?: Bridge } } }
  return w.webkit?.messageHandlers?.freeframe ?? null
}

export function inMacApp(): boolean {
  return bridge() !== null
}

type Region = { start: number; end: number } | null | undefined

function payload(item: SfxItem, region?: Region) {
  const root = macRoot()
  const whole = !region || region.end <= region.start
  return {
    id: whole ? item.id : `${item.id}-${region!.start.toFixed(3)}-${region!.end.toFixed(3)}`,
    url: fileHref(item, region),
    name: fileName(item, region),
    // The original on the mounted share, when the whole sound is wanted.
    local: whole && root ? `${root}/${item.rel_path}` : null,
  }
}

/** Get the file ready ahead of a drag (it's fetched if not on the share). */
export function prepareDrag(item: SfxItem, region?: Region) {
  bridge()?.postMessage({ kind: 'prepare', ...payload(item, region) })
}

/** Pressing on a sound (Mac app): the app starts a real file drag as soon
 *  as the mouse moves, from the mouse event itself. */
export function armDrag(item: SfxItem, region?: Region, from?: Picture) {
  bridge()?.postMessage({ kind: 'arm', ...payload(item, region), ...picture(from) })
}

/** What was pressed (the row) and where, so the app drags a picture of the
 *  row as the browser does, rather than a bare file icon. */
type Picture = { el: Element; x: number; y: number }

function picture(from?: Picture) {
  if (!from) return {}
  const r = from.el.getBoundingClientRect()
  return { rect: { x: r.left, y: r.top, w: r.width, h: r.height }, at: { x: from.x, y: from.y } }
}

/** For onPointerDown: the pressed element and the pointer. */
export function pressed(e: { currentTarget: Element; clientX: number; clientY: number }): Picture {
  return { el: e.currentTarget, x: e.clientX, y: e.clientY }
}

/** Several sounds at once: each its own file in one drag. Older app builds
 *  take the first. */
export function armDragMany(items: SfxItem[], from?: Picture) {
  if (!items.length) return
  bridge()?.postMessage({ kind: 'arm', ...payload(items[0]), items: items.map((x) => payload(x)), ...picture(from) })
}

/** Which Mac app: 2 and up start drags from the mouse (armDrag); the first
 *  builds start one when the page asks, as the drag begins. */
function appVersion(): number {
  if (typeof window === 'undefined') return 0
  return Number((window as unknown as { __reviewApp?: number }).__reviewApp ?? (bridge() ? 1 : 0))
}

/** In the Mac app the page's own drag never starts (the app's does): true.
 *  Elsewhere: false. */
export function nativeDrag(e: { preventDefault: () => void }, item?: SfxItem, region?: Region): boolean {
  const b = bridge()
  if (!b) return false
  e.preventDefault()
  if (appVersion() < 2 && item) b.postMessage({ kind: 'drag', ...payload(item, region) })
  return true
}
