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

function payload(item: SfxItem, region: Region) {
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

/** In the Mac app: start a native file drag and return true (the page's own
 *  drag is cancelled). Elsewhere: false. */
export function nativeDrag(e: { preventDefault: () => void }, item: SfxItem, region?: Region): boolean {
  const b = bridge()
  if (!b) return false
  e.preventDefault()
  b.postMessage({ kind: 'drag', ...payload(item, region) })
  return true
}
