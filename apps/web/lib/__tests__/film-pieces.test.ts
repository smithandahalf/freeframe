import { describe, expect, it } from 'vitest'
import { FilmPieces } from '../film-pieces'

const piece = (n: number, fill = 1) => new Uint8Array(n).fill(fill).buffer

describe('film pieces', () => {
  it('fetched once: the second waits, and is given it', () => {
    const p = new FilmPieces(100)
    expect(p.take('a', 0)).toBeNull()
    expect(p.claim('a', 0)).toBe(true)
    expect(p.claim('a', 0)).toBe(false)
    let told = 0
    p.wait('a', () => told++)
    p.done('a', 0, piece(10, 7))
    expect(told).toBe(1)
    expect(new Uint8Array(p.take('a', 0)!)[0]).toBe(7)
  })
  it('each has a copy of its own', () => {
    const p = new FilmPieces(100)
    const mine = piece(10, 7)
    p.claim('a', 0)
    p.done('a', 0, mine)
    new Uint8Array(mine).fill(0)
    const one = new Uint8Array(p.take('a', 0)!)
    one.fill(1)
    expect(new Uint8Array(p.take('a', 0)!)[0]).toBe(7)
  })
  it('given up on: whoever waits fetches it', () => {
    const p = new FilmPieces(100)
    p.claim('a', 0)
    let mine = false
    p.wait('a', () => (mine = p.claim('a', 0)))
    p.done('a', 0, null)
    expect(mine).toBe(true)
    expect(p.take('a', 0)).toBeNull()
  })
  it('one that stopped waiting is left alone', () => {
    const p = new FilmPieces(100)
    p.claim('a', 0)
    let told = 0
    p.wait('a', () => told++)()
    p.done('a', 0, piece(1))
    expect(told).toBe(0)
  })
  it('never more than its limit, and the furthest off goes first', () => {
    const p = new FilmPieces(30)
    for (const s of [0, 2, 4, 100]) {
      p.claim(`${s}`, s)
      p.done(`${s}`, s, piece(10))
      expect(p.bytes).toBeLessThanOrEqual(30)
    }
    expect(p.take('100', 100)).not.toBeNull()
    expect(p.take('0', 0)).toBeNull()
    expect(p.take('4', 4)).not.toBeNull()
    p.clear()
    expect(p.bytes).toBe(0)
    expect(p.take('4', 4)).toBeNull()
  })
})
