/**
 * The floating stack that follows the cursor while files and folders are
 * dragged, as Frame.io does: up to three thumbnails, fanned slightly, each
 * trailing the pointer a little more than the one above it and tilting with
 * the motion, plus a count when there are more than one.
 *
 * The browser's own drag image is a flat snapshot that can't move on its own,
 * so it is replaced with a transparent pixel and this is drawn instead: plain
 * DOM in a fixed layer, positioned on each animation frame from the latest
 * `dragover`, so nothing in React re-renders while it moves.
 */

export interface DragStackItem {
  /** Thumbnail URL; without one, a tile with the kind's icon. */
  thumb?: string | null
  name: string
  kind: 'asset' | 'folder'
}

const TRANSPARENT =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
let blank: HTMLImageElement | null = null
function blankImage(): HTMLImageElement {
  if (!blank) {
    blank = new Image()
    blank.src = TRANSPARENT
  }
  return blank
}
// Load it before the first drag: an image that hasn't loaded yet is ignored
// by setDragImage, and the browser's snapshot would show for that drag.
if (typeof window !== 'undefined') blankImage()

const CARD_W = 132
const CARD_H = 74
const FOLDER_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>'
const FILE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m10 9 5 3-5 3z"/></svg>'

let active: (() => void) | null = null

const nextFrame = (cb: () => void): number =>
  typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : (setTimeout(cb, 16) as unknown as number)
const cancelFrame = (id: number) =>
  typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id)

function card(item: DragStackItem, depth: number): HTMLDivElement {
  const el = document.createElement('div')
  Object.assign(el.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: `${CARD_W}px`,
    height: `${CARD_H}px`,
    borderRadius: '8px',
    overflow: 'hidden',
    background: 'var(--color-bg-tertiary, #2a2d3a)',
    border: '1px solid rgba(255,255,255,0.12)',
    boxShadow: depth === 0 ? '0 12px 28px rgba(0,0,0,0.45)' : '0 6px 16px rgba(0,0,0,0.35)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: 'rgba(255,255,255,0.55)',
    willChange: 'transform',
    zIndex: String(10 - depth),
  } as Partial<CSSStyleDeclaration>)
  if (item.thumb) {
    const img = document.createElement('img')
    img.src = item.thumb
    img.alt = ''
    img.draggable = false
    Object.assign(img.style, { width: '100%', height: '100%', objectFit: 'cover', display: 'block' })
    el.appendChild(img)
  } else {
    el.innerHTML = item.kind === 'folder' ? FOLDER_SVG : FILE_SVG
  }
  if (depth === 0) {
    const label = document.createElement('div')
    label.textContent = item.name
    Object.assign(label.style, {
      position: 'absolute',
      left: '0',
      right: '0',
      bottom: '0',
      padding: '14px 7px 4px',
      font: '500 10px/1.2 system-ui, sans-serif',
      color: '#fff',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      background: 'linear-gradient(transparent, rgba(0,0,0,0.75))',
    } as Partial<CSSStyleDeclaration>)
    el.appendChild(label)
  }
  return el
}

/** Call from a `dragstart` handler with what is being dragged. */
export function startDragStack(e: React.DragEvent | DragEvent, items: DragStackItem[]): void {
  if (typeof document === 'undefined' || items.length === 0 || !e.dataTransfer) return
  active?.()
  try {
    e.dataTransfer.setDragImage(blankImage(), 0, 0)
  } catch {
    return // no custom image: leave the browser's own
  }

  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  const layer = document.createElement('div')
  Object.assign(layer.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: '0',
    height: '0',
    pointerEvents: 'none',
    zIndex: '2147483000',
  } as Partial<CSSStyleDeclaration>)

  const shown = items.slice(0, 3)
  const cards = shown.map((item, i) => card(item, i))
  // Bottom of the stack first, so the top card is drawn last.
  for (let i = cards.length - 1; i >= 0; i--) layer.appendChild(cards[i])

  if (items.length > 1) {
    const badge = document.createElement('div')
    badge.textContent = String(items.length)
    Object.assign(badge.style, {
      position: 'absolute',
      left: `${CARD_W - 12}px`,
      top: '-10px',
      minWidth: '22px',
      height: '22px',
      padding: '0 6px',
      borderRadius: '11px',
      background: 'var(--color-accent, #5b6cff)',
      color: '#fff',
      font: '600 11px/22px system-ui, sans-serif',
      textAlign: 'center',
      boxShadow: '0 4px 10px rgba(0,0,0,0.35)',
      zIndex: '20',
      willChange: 'transform',
    } as Partial<CSSStyleDeclaration>)
    layer.appendChild(badge)
    cards.push(badge as HTMLDivElement)
  }
  document.body.appendChild(layer)

  // Offsets so the cursor sits just above the top card's corner.
  const OX = 14
  const OY = 12
  let tx = 'clientX' in e ? e.clientX : 0
  let ty = 'clientY' in e ? e.clientY : 0
  const pos = cards.map(() => ({ x: tx, y: ty }))
  let lastX = tx
  let shownAt = performance.now()
  let raf = 0
  let ending = false

  const onOver = (ev: DragEvent) => {
    // Some browsers report 0,0 for the last events of a drag; ignore those.
    if (ev.clientX === 0 && ev.clientY === 0) return
    tx = ev.clientX
    ty = ev.clientY
  }

  const frame = () => {
    const vx = tx - lastX
    lastX += vx * 0.5
    const appear = Math.min(1, (performance.now() - shownAt) / 140)
    cards.forEach((el, i) => {
      const isBadge = i >= shown.length
      const depth = isBadge ? 0 : i
      // The top card keeps up; each one under it lags a bit more.
      const follow = reduce ? 1 : isBadge ? 0.55 : 0.55 - depth * 0.14
      const p = pos[i]
      p.x += (tx - p.x) * follow
      p.y += (ty - p.y) * follow
      const fanX = isBadge ? 0 : depth * 6
      const fanY = isBadge ? 0 : depth * 5
      const tilt = reduce ? 0 : Math.max(-12, Math.min(12, vx * 0.6)) * (isBadge ? 0.3 : 1 - depth * 0.25)
      const rest = isBadge ? 0 : [0, -5, 4][depth]
      const scale = ending ? 0.85 : 0.92 + 0.08 * appear
      el.style.transform = `translate(${p.x + OX + fanX}px, ${p.y + OY + fanY}px) rotate(${rest + tilt}deg) scale(${scale})`
      el.style.opacity = String(ending ? 0 : appear)
    })
    raf = nextFrame(frame)
  }

  const cleanup = () => {
    cancelFrame(raf)
    document.removeEventListener('dragover', onOver, true)
    document.removeEventListener('drop', finish, true)
    document.removeEventListener('dragend', finish, true)
    layer.remove()
    if (active === cleanup) active = null
  }
  function finish() {
    if (ending) return
    ending = true
    cards.forEach((el) => (el.style.transition = 'opacity 140ms ease-out, transform 140ms ease-out'))
    setTimeout(cleanup, 160)
  }

  document.addEventListener('dragover', onOver, true)
  document.addEventListener('drop', finish, true)
  document.addEventListener('dragend', finish, true)
  active = cleanup
  shownAt = performance.now()
  raf = nextFrame(frame)
}
