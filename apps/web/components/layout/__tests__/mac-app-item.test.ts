import { describe, expect, it } from 'vitest'
import { newer } from '../mac-app-item'

describe('newer', () => {
  it('compares build numbers as numbers', () => {
    expect(newer('1.0.30', '1.0.5')).toBe(true)
    expect(newer('1.0.5', '1.0.30')).toBe(false)
    expect(newer('1.0.30', '1.0.30')).toBe(false)
  })
})
