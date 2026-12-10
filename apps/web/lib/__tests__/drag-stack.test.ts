import { describe, it, expect, vi, afterEach } from 'vitest'
import { startDragStack } from '../drag-stack'

function dragEvent() {
  const setDragImage = vi.fn()
  return { e: { clientX: 100, clientY: 80, dataTransfer: { setDragImage } } as unknown as DragEvent, setDragImage }
}

afterEach(async () => {
  // End the drag and let the stack's fade-out finish removing it.
  document.dispatchEvent(new Event('dragend'))
  await new Promise((r) => setTimeout(r, 200))
})

describe('startDragStack', () => {
  it('hides the browser snapshot and floats up to three cards with a count', () => {
    const { e, setDragImage } = dragEvent()
    startDragStack(e, [
      { kind: 'asset', name: 'A.mov', thumb: 'https://x/a.jpg' },
      { kind: 'asset', name: 'B.mov' },
      { kind: 'folder', name: 'Stems' },
      { kind: 'asset', name: 'C.mov' },
    ])
    expect(setDragImage).toHaveBeenCalled()
    const layer = document.body.lastElementChild as HTMLElement
    expect(layer.style.position).toBe('fixed')
    expect(layer.style.pointerEvents).toBe('none')
    // three cards plus the badge
    expect(layer.children).toHaveLength(4)
    expect(layer.textContent).toContain('4')
    expect(layer.textContent).toContain('A.mov')
  })

  it('a single item gets no count badge', () => {
    const { e } = dragEvent()
    startDragStack(e, [{ kind: 'folder', name: 'Stems' }])
    const layer = document.body.lastElementChild as HTMLElement
    expect(layer.children).toHaveLength(1)
  })

  it('goes away when the drag ends', async () => {
    const { e } = dragEvent()
    const before = document.body.children.length
    startDragStack(e, [{ kind: 'asset', name: 'A.mov' }])
    expect(document.body.children.length).toBe(before + 1)
    document.dispatchEvent(new Event('dragend'))
    await new Promise((r) => setTimeout(r, 200))
    expect(document.body.children.length).toBe(before)
  })
})
