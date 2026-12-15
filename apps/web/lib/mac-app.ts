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
export function armDrag(item: SfxItem, region?: Region) {
  bridge()?.postMessage({ kind: 'arm', ...payload(item, region) })
}

/** Several sounds at once: each its own file in one drag. Older app builds
 *  take the first. */
export function armDragMany(items: SfxItem[]) {
  if (!items.length) return
  bridge()?.postMessage({ kind: 'arm', ...payload(items[0]), items: items.map((x) => payload(x)) })
}

/** In the Mac app the page's own drag never starts (the app's does): true.
 *  Elsewhere: false. */
export function nativeDrag(e: { preventDefault: () => void }): boolean {
  if (!bridge()) return false
  e.preventDefault()
  return true
}
