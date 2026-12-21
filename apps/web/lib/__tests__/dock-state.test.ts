import { describe, expect, it, vi } from 'vitest'
import { CORNER_STRIP, cornerWidth, getCorner, setCorner, subscribeCorner } from '@/lib/dock-state'

describe('corner room', () => {
  it('keeps clear the width of the buttons shown, none when none', () => {
    expect(cornerWidth({ tabs: 0, mini: false })).toBe(0)
    expect(cornerWidth({ tabs: 1, mini: false })).toBe(16 + 36 + 12)
    expect(cornerWidth({ tabs: 2, mini: false })).toBe(16 + 36 * 2 + 6 + 12)
  })
  it('a strip holds the 36px buttons with 12px above and below', () => {
    expect(CORNER_STRIP).toBe(60)
  })
  it('tells listeners only when what is in the corner changes', () => {
    const f = vi.fn()
    const off = subscribeCorner(f)
    setCorner({ tabs: 2, mini: false })
    setCorner({ tabs: 2, mini: false })
    expect(f).toHaveBeenCalledTimes(1)
    expect(getCorner()).toEqual({ tabs: 2, mini: false })
    setCorner({ tabs: 1, mini: true })
    expect(f).toHaveBeenCalledTimes(2)
    setCorner({ tabs: 0, mini: false })
    expect(getCorner()).toEqual({ tabs: 0, mini: false })
    off()
    setCorner({ tabs: 2, mini: false })
    expect(f).toHaveBeenCalledTimes(3)
    setCorner({ tabs: 0, mini: false })
  })
})
