import { describe, it, expect, vi } from 'vitest'
import * as React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { GuidesOverlay, ViewMenu } from '../player-view-tools'

describe('GuidesOverlay', () => {
  it('letterboxes a wider ratio over a 16:9 picture', () => {
    const { container } = render(<GuidesOverlay guide="2.39" safe={false} pictureAspect={16 / 9} />)
    const bars = container.querySelectorAll('[data-testid="player-guides"] > div')
    expect(bars).toHaveLength(2)
    // (1 - 1.778/2.39) / 2 = 12.8% top and bottom
    expect(parseFloat((bars[0] as HTMLElement).style.height)).toBeCloseTo(12.8, 0)
  })

  it('pillarboxes a vertical ratio', () => {
    const { container } = render(<GuidesOverlay guide="9:16" safe={false} pictureAspect={16 / 9} />)
    const bars = container.querySelectorAll('[data-testid="player-guides"] > div')
    expect((bars[0] as HTMLElement).style.width).not.toBe('')
  })

  it('draws nothing for None without safe areas, and two boxes with them', () => {
    const { container, rerender } = render(<GuidesOverlay guide="none" safe={false} pictureAspect={16 / 9} />)
    expect(container.querySelector('[data-testid="player-guides"]')).toBeNull()
    rerender(<GuidesOverlay guide="none" safe pictureAspect={16 / 9} />)
    expect(container.querySelectorAll('[data-testid="player-guides"] > div')).toHaveLength(2)
  })
})

describe('ViewMenu', () => {
  it('picks a guide, a zoom, and asks for a still', () => {
    const onGuide = vi.fn()
    const onZoom = vi.fn()
    const onStill = vi.fn()
    render(<ViewMenu guide="none" onGuide={onGuide} safe={false} onSafe={vi.fn()} zoom={1} onZoom={onZoom} onStill={onStill} />)
    fireEvent.click(screen.getByLabelText('View options'))
    fireEvent.click(screen.getByText('1.85 : 1'))
    expect(onGuide).toHaveBeenCalledWith('1.85')
    fireEvent.click(screen.getByText('200%'))
    expect(onZoom).toHaveBeenCalledWith(2)
    fireEvent.click(screen.getByText('Download still'))
    expect(onStill).toHaveBeenCalled()
  })
})
