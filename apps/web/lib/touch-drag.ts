'use client'

/**
 * Press, hold and drag on a phone or tablet (fork): what the mouse does with
 * drag and drop, which touch screens don't have. Hold an item for a moment
 * (a short buzz says it's picked up), then drag it onto a folder and let go to
 * move it there, with everything selected along with it if it's part of the
 * selection. Holding still instead brings up the item's menu as before:
 * moving first is what makes it a drag.
 *
 * Drop targets are any element carrying `data-drop-folder="<folder id>"`.
 */
import * as React from 'react'

export interface TouchDragPayload {
  assetIds: string[]
  folderIds: string[]
  /** What the ghost says, e.g. "LP_WIP_v05.mov" or "3 items". */
  label: string
  /** A picture for the ghost, if there is one. */
  thumbnail?: string | null
}

/**
 * True on a touch-first device (a phone or tablet without a mouse). There the
 * items are not `draggable`: Android Chrome turns a long press on a draggable
 * element into its own drag, which takes the touch away from useTouchDrag.
 */
export function useCoarsePointer(): boolean {
  return React.useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia('(pointer: coarse)')
      mq.addEventListener('change', cb)
      return () => mq.removeEventListener('change', cb)
    },
    () => window.matchMedia('(pointer: coarse)').matches,
    () => false,
  )
}

const HOLD_MS = 320
const SLOP_PX = 10
const EDGE_PX = 72

function ghostElement(p: TouchDragPayload): HTMLDivElement {
  const el = document.createElement('div')
  el.setAttribute('aria-hidden', 'true')
  Object.assign(el.style, {
    position: 'fixed',
    left: '0px',
    top: '0px',
    zIndex: '9999',
    pointerEvents: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    maxWidth: '240px',
    padding: '6px 10px 6px 6px',
    borderRadius: '10px',
    background: 'rgba(20,22,30,0.92)',
    color: '#fff',
    font: '500 13px/1.2 system-ui, sans-serif',
    boxShadow: '0 12px 32px rgba(0,0,0,0.45)',
    transform: 'translate(-9999px,-9999px)',
    willChange: 'transform',
  } as CSSStyleDeclaration)
  const pic = document.createElement('div')
  Object.assign(pic.style, {
    width: '44px',
    height: '28px',
    borderRadius: '5px',
    flexShrink: '0',
    background: p.thumbnail ? `center / cover no-repeat url("${p.thumbnail.replace(/"/g, '%22')}")` : 'rgba(255,255,255,0.12)',
  } as CSSStyleDeclaration)
  const text = document.createElement('span')
  text.textContent = p.label
  Object.assign(text.style, { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as CSSStyleDeclaration)
  el.append(pic, text)
  return el
}

function scrollParent(from: Element | null): HTMLElement | null {
  let el = from?.parentElement ?? null
  while (el) {
    const oy = getComputedStyle(el).overflowY
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) return el
    el = el.parentElement
  }
  return null
}

/**
 * Returns `bind(payloadFor)`: spread its result on an item. `onDrop` gets the
 * folder it was let go on, and what was carried.
 */
export function useTouchDrag(
  enabled: boolean,
  onDrop: (folderId: string, payload: TouchDragPayload) => void,
) {
  const dropRef = React.useRef(onDrop)
  React.useEffect(() => {
    dropRef.current = onDrop
  })

  return React.useCallback(
    (payloadFor: () => TouchDragPayload) => {
      if (!enabled) return {}
      const onTouchStart = (e: React.TouchEvent<HTMLElement>) => {
        if (e.touches.length !== 1) return
        const source = e.currentTarget
        const t = e.touches[0]
        const start = { x: t.clientX, y: t.clientY }
        let last = start
        let armed = false
        let payload: TouchDragPayload | null = null
        let ghost: HTMLDivElement | null = null
        let over: HTMLElement | null = null
        let scroller: HTMLElement | null = null
        let raf = 0

        const hold = window.setTimeout(() => {
          armed = true
          try {
            navigator.vibrate?.(12)
          } catch {
            /* no buzz */
          }
        }, HOLD_MS)

        const setOver = (el: HTMLElement | null) => {
          if (el === over) return
          over?.removeAttribute('data-touch-over')
          over = el
          over?.setAttribute('data-touch-over', '')
        }

        const autoScroll = () => {
          raf = 0
          if (!ghost) return
          const h = window.innerHeight
          const dy = last.y < EDGE_PX ? -12 : last.y > h - EDGE_PX ? 12 : 0
          if (dy) {
            if (scroller) scroller.scrollBy(0, dy)
            else window.scrollBy(0, dy)
            raf = requestAnimationFrame(autoScroll)
          }
        }

        const move = (ev: TouchEvent) => {
          const p = ev.touches[0]
          if (!p) return
          last = { x: p.clientX, y: p.clientY }
          const dist = Math.hypot(last.x - start.x, last.y - start.y)
          if (!armed) {
            // Moving before the hold is a scroll: let it be one.
            if (dist > SLOP_PX) end()
            return
          }
          // Picked up: the page must not scroll under the finger.
          ev.preventDefault()
          if (!ghost) {
            if (dist < 4) return
            payload = payloadFor()
            ghost = ghostElement(payload)
            document.body.appendChild(ghost)
            scroller = scrollParent(source)
            source.style.opacity = '0.45'
          }
          ghost.style.transform = `translate(${last.x - 22}px, ${last.y - 50}px)`
          const target = document.elementFromPoint(last.x, last.y)?.closest<HTMLElement>('[data-drop-folder]') ?? null
          const id = target?.dataset.dropFolder
          setOver(target && id && !payload?.folderIds.includes(id) ? target : null)
          if (!raf) raf = requestAnimationFrame(autoScroll)
        }

        // While something is being carried, the long press must not also
        // open a menu (the item's, or the browser's for a link or picture).
        const noMenu = (ev: Event) => {
          if (ghost) {
            ev.preventDefault()
            ev.stopPropagation()
          }
        }

        const end = () => {
          window.clearTimeout(hold)
          document.removeEventListener('contextmenu', noMenu, true)
          document.removeEventListener('touchmove', move)
          document.removeEventListener('touchend', finish)
          document.removeEventListener('touchcancel', end)
          if (raf) cancelAnimationFrame(raf)
          ghost?.remove()
          source.style.opacity = ''
          const target = over
          setOver(null)
          return target
        }

        const finish = () => {
          const carried = ghost ? payload : null
          const target = end()
          const id = target?.dataset.dropFolder
          if (carried && id) dropRef.current(id, carried)
        }

        document.addEventListener('contextmenu', noMenu, true)
        document.addEventListener('touchmove', move, { passive: false })
        document.addEventListener('touchend', finish)
        document.addEventListener('touchcancel', end)
      }
      return {
        onTouchStart,
        // iOS: no "save image" callout or text selection on the long press.
        style: { WebkitTouchCallout: 'none' } as React.CSSProperties,
      }
    },
    [enabled],
  )
}
