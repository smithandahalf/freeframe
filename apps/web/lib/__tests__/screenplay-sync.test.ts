import { describe, expect, it } from 'vitest'
import type { ScriptElement } from '@/lib/screenplay'
import { applyOps, diffOps } from '@/lib/screenplay-sync'

const el = (id: string, text: string, type: ScriptElement['type'] = 'action'): ScriptElement => ({ id, type, text })
const BASE = [el('a', 'INT. DINER', 'scene'), el('b', 'Rain.'), el('c', 'MAYA', 'character'), el('d', 'Hi.', 'dialogue')]

describe('co-writing ops', () => {
  it('turn edits, inserts, moves and deletes into ops that rebuild the script', () => {
    const local = [el('b', 'Rain hammers.'), el('a', 'INT. DINER', 'scene'), el('x', 'New line.'), el('d', 'Hi.', 'dialogue')]
    const ops = diffOps(BASE, local)
    expect(applyOps(BASE, ops)).toEqual(local)
  })

  it("fold my unsaved work into someone else's newer script", () => {
    const mine = diffOps(BASE, [el('a', 'INT. DINER', 'scene'), el('b', 'Rain hammers.'), el('c', 'MAYA', 'character'), el('d', 'Hi.', 'dialogue')])
    // They added a line after d and changed c.
    const theirs = [el('a', 'INT. DINER', 'scene'), el('b', 'Rain.'), el('c', 'MAYA (V.O.)', 'character'), el('d', 'Hi.', 'dialogue'), el('e', 'She leaves.')]
    const merged = applyOps(theirs, mine)
    expect(merged.map((e) => e.text)).toEqual(['INT. DINER', 'Rain hammers.', 'MAYA (V.O.)', 'Hi.', 'She leaves.'])
  })
})
