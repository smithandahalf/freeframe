import { describe, expect, it } from 'vitest'
import { fromFountain, layoutGroups, toFountain } from '@/lib/screenplay'

const SRC = `INT. CAR - NIGHT

MAYA
Where were you?

JOHN ^
At my brother's.

They stare.
`

describe('dual dialogue', () => {
  it('reads and writes the Fountain caret', () => {
    const doc = fromFountain(SRC)
    const john = doc.elements.find((e) => e.type === 'character' && e.text === 'JOHN')!
    expect(john.dual).toBe(true)
    expect(toFountain(doc)).toContain('JOHN ^\nAt my brother')
  })

  it('lays the two speeches side by side', () => {
    const doc = fromFountain(SRC)
    const groups = layoutGroups(doc.elements)
    const pair = groups.find((g) => g.kind === 'dual')
    expect(pair).toBeTruthy()
    if (pair?.kind === 'dual') {
      expect(pair.left.map((i) => doc.elements[i].text)).toEqual(['MAYA', 'Where were you?'])
      expect(pair.right.map((i) => doc.elements[i].text)).toEqual(['JOHN', "At my brother's."])
    }
    expect(groups.filter((g) => g.kind === 'one').length).toBe(2)
  })
})
