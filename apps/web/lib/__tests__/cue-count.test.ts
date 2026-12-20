import { describe, it, expect } from 'vitest'
import { cueCountLine } from '../cue-sheet'

const c = (len: number, hidden = false) => ({ record_in: 0, record_out: len, hidden })

describe('cue sheet count line (fork)', () => {
  const all = [c(24 * 60), c(24 * 67), c(24 * 30, true)]
  it('counts and totals the same cues when nothing is filtered', () => {
    expect(cueCountLine(all, all.filter((x) => !x.hidden), 24, false)).toBe('2 cues · total 2:07')
  })
  it('shows the filtered count and length beside the whole sheet’s', () => {
    expect(cueCountLine(all, [all[1]], 24, true)).toBe('1 of 2 cues · 1:07 filtered · 2:07 total')
  })
  it('leaves hidden cues out of both', () => {
    expect(cueCountLine([c(24 * 10, true)], [], 24, true)).toBe('0 of 0 cues · 0:00 filtered · 0:00 total')
  })
})
