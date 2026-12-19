import { describe, it, expect } from 'vitest'
import { DEFAULT_LOOK, fitScale, type Look } from '../titles'

// A canvas whose text is 0.6 of its size wide per letter (fork).
function fakeCtx() {
  const c = {
    font: '',
    letterSpacing: '0px',
    measureText(text: string) {
      const px = Number(/(\d+(?:\.\d+)?)px/.exec(c.font)?.[1] ?? 10)
      return { width: text.length * px * 0.6 }
    },
  }
  return c as unknown as CanvasRenderingContext2D
}

const look = (p: Partial<Look>): Look => ({ ...DEFAULT_LOOK, x: 50, y: 50, align: 'center', stack: 'role_above', ...p })

describe('titles fit the frame (fork)', () => {
  it('leaves a card that fits as it is', () => {
    expect(fitScale(fakeCtx(), 1920, 1080, look({ size: 56, role_size: 24 }), { role: 'Editor', names: ['Ann Lee'] })).toBe(1)
  })

  it('shrinks a long name to fit inside the margins, role and name alike', () => {
    const s = fitScale(fakeCtx(), 1920, 1080, look({ size: 200, role_size: 80 }), { role: 'Director of Photography', names: ['Bartholomew Montgomery-Smythe'] })
    // 29 letters at 200 px is 3480 px wide; 90% of the frame is 1728.
    expect(s).toBeCloseTo(1728 / 3480, 3)
  })

  it('uses the room on the side it is anchored to', () => {
    const left = fitScale(fakeCtx(), 1920, 1080, look({ size: 100, align: 'left', x: 60 }), { role: '', names: ['A very long name indeed'] })
    // From 60% of the frame to its 95% edge: 672 px for 1380 px of text.
    expect(left).toBeCloseTo(672 / 1380, 3)
  })
})
