import { describe, it, expect } from 'vitest'
import { matchFiles, musicKey, nameScore, titleFromFile } from '../music-match'

const f = (name: string) => new File(['x'], name)

describe('music files to the AAF’s music (fork)', () => {
  it('ignores extension, subclip timecode and punctuation', () => {
    expect(musicKey('Love is in the air 05_04_49_04.wav')).toBe(musicKey('Love is in the air.wav'))
    expect(musicKey('10 - Jerskin Fendrix - Paris _ Poor Things')).toBe(musicKey('10 - Jerskin Fendrix - Paris | Poor Things.m4a'))
  })

  it('scores a different track number as close, a different take as no match', () => {
    expect(nameScore('07 - James Horner - Rampage Through Town.mp3', ['05 - James Horner - Rampage Through Town'])).toBeGreaterThan(0.9)
    expect(nameScore('DDD theme warm.wav', ['DDD theme try1.wav'])).toBeLessThan(0.9)
  })

  it('takes each piece of music once, best fit first', () => {
    const targets = [
      { id: 'a', names: ['DDD theme try1.wav'] },
      { id: 'b', names: ['DDD theme warm.wav'] },
      { id: 'c', names: ['Randy Newman - The Sunglasses'] },
    ]
    const m = matchFiles([f('DDD theme warm.wav'), f('DDD theme try1.wav'), f('Randy Newman - The Sunglasses.mp3'), f('unknown.wav')], targets)
    expect(m.map((x) => x.target)).toEqual(['b', 'a', 'c', null])
  })

  it('titles a new file without its number or extension', () => {
    expect(titleFromFile('03 - Main Title.mp3')).toBe('Main Title')
  })
})

import { addBulkRows, bulkConflicts, BULK_NEW, BULK_SKIP } from '../music-match'

describe('adding more files keeps what was chosen (fork)', () => {
  const targets = [
    { id: 'a', names: ['Theme.wav'] },
    { id: 'b', names: ['Chase.wav'] },
  ]
  it('keeps a match, a skip and new music made by hand', () => {
    let rows = addBulkRows([], [{ file: f('Theme.wav'), dirs: [] }, { file: f('Other.wav'), dirs: [] }], targets, true)
    expect(rows.map((r) => r.target)).toEqual([BULK_NEW, 'a'])
    rows = rows.map((r) => (r.file.name === 'Other.wav' ? { ...r, target: 'b', manual: true } : { ...r, target: BULK_SKIP, manual: true }))
    rows = addBulkRows(rows, [{ file: f('Chase.wav'), dirs: [] }], targets, true)
    const t = Object.fromEntries(rows.map((r) => [r.file.name, r.target]))
    // Theme stays skipped, Other stays on Chase; the new Chase file doesn't take it.
    expect(t).toEqual({ 'Theme.wav': BULK_SKIP, 'Other.wav': 'b', 'Chase.wav': BULK_NEW })
  })

  it('finds two files going to one piece of music, even with the same name', () => {
    const a = new File(['x'], 'Theme.wav')
    const b = new File(['xy'], 'Theme.wav')
    const rows = [
      { file: a, dirs: ['Composer'], target: 'a', score: 1 },
      { file: b, dirs: ['Composer', 'old'], target: 'a', score: 1, manual: true },
      { file: f('Chase.wav'), dirs: [], target: 'b', score: 1 },
    ]
    expect([...bulkConflicts(rows)]).toEqual([['a', [0, 1]]])
  })

  it('doesn’t add the same file twice', () => {
    const file = f('Theme.wav')
    const rows = addBulkRows([], [{ file, dirs: [] }], targets, false)
    expect(addBulkRows(rows, [{ file, dirs: [] }], targets, false)).toHaveLength(1)
  })
})
