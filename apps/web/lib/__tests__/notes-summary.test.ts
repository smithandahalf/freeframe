import { describe, expect, it } from 'vitest'
import { counts, groupByPerson, notesAsText, toSummaryNotes } from '@/lib/notes-summary'

const c = (id: string, t: number | null, who: string, body: string, resolved = false) => ({
  id, parent_id: null, timecode_start: t, body, resolved, visibility: 'public', author: { name: who }, replies: [],
})

const notes = toSummaryNotes([
  c('a', null, 'Mike', 'Music too loud overall'),
  c('b', 12, 'Dana', 'Trim the head', true),
  c('c', 3, 'Dana', 'Colour is warm\nin this shot'),
  { ...c('r', 4, 'Dana', 'reply'), parent_id: 'c' },
])

describe('notes summary', () => {
  it('keeps top-level notes in timecode order, general last', () => {
    expect(notes.map((n) => n.id)).toEqual(['c', 'b', 'a'])
  })

  it('counts open, done and people', () => {
    expect(counts(notes)).toEqual({ open: 2, done: 1, people: 2, unsent: 2 })
  })

  it('groups busiest person first', () => {
    expect(groupByPerson(notes).map(([who, l]) => [who, l.length])).toEqual([['Dana', 2], ['Mike', 1]])
  })

  it('writes a pasteable checklist', () => {
    const text = notesAsText({ title: 'Cut v5', notes, fmt: (s) => `00:00:${String(s).padStart(2, '0')}:00` })
    expect(text).toBe(
      'Cut v5\n\n' +
        '[ ] 00:00:03:00  Dana: Colour is warm / in this shot\n' +
        '[x] 00:00:12:00  Dana: Trim the head\n' +
        '[ ] General      Mike: Music too loud overall\n',
    )
  })
})
