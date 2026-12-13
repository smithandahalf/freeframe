import { describe, expect, it } from 'vitest'
import { emptyDoc, type ScriptElement } from '@/lib/screenplay'
import { diffDrafts, findMatches, moveScene, omittedBody, replaceAll, reports, withoutOmitted } from '@/lib/screenplay-tools'

let n = 0
const el = (type: ScriptElement['type'], text: string, extra: Partial<ScriptElement> = {}): ScriptElement => ({ id: `e${n++}`, type, text, ...extra })

function script() {
  return [
    el('scene', 'INT. DINER - NIGHT'),
    el('character', 'Maya'),
    el('dialogue', 'You said nine.'),
    el('scene', 'EXT. PIER - DAY'),
    el('action', 'John hides the case.'),
    el('character', 'JOHN (CONT\'D)'),
    el('dialogue', 'Nobody finds it here, Maya.'),
    el('scene', 'INT. CAR - NIGHT', { omitted: true }),
    el('action', 'They drive.'),
  ]
}

describe('screenplay tools', () => {
  it('moves a whole scene', () => {
    const s = script()
    const moved = moveScene(s, 1, 0)
    expect(moved.map((e) => e.text).slice(0, 3)).toEqual(['EXT. PIER - DAY', 'John hides the case.', "JOHN (CONT'D)"])
    expect(moved).toHaveLength(s.length)
  })

  it('finds and replaces, or renames a character in cues only', () => {
    const s = script()
    expect(findMatches(s, 'maya', { caseSensitive: false, wholeWord: true, cuesOnly: false })).toHaveLength(2)
    const r = replaceAll(s, 'Maya', 'Rosa', { caseSensitive: true, wholeWord: true, cuesOnly: true })
    expect(r.count).toBe(1)
    expect(r.elements[1].text).toBe('Rosa')
    expect(r.elements[6].text).toContain('Maya')
  })

  it('omits a scene: the heading stays as OMITTED, the body leaves the print', () => {
    const s = script()
    expect(Array.from(omittedBody(s))).toEqual([8])
    const d = withoutOmitted({ ...emptyDoc('x'), elements: s })
    expect(d.elements.at(-1)?.text).toBe('OMITTED')
    expect(d.elements).toHaveLength(8)
  })

  it('reports characters, locations and scenes', () => {
    const r = reports({ ...emptyDoc('x'), elements: script() })
    expect(r.characters.map((c) => c.name).sort()).toEqual(['JOHN', 'MAYA'])
    expect(r.characters.find((c) => c.name === 'JOHN')?.words).toBe(5)
    expect(r.locations.map((l) => l.location)).toContain('DINER')
    expect(r.scenes[2].omitted).toBe(true)
  })

  it('compares two drafts', () => {
    const a = script()
    const b = a.map((e) => ({ ...e }))
    b[2] = { ...b[2], text: 'You said ten.' }
    b.splice(4, 1)
    const d = diffDrafts(a, b)
    expect(d.filter((r) => r.kind === 'changed').map((r) => r.new?.text)).toEqual(['You said ten.'])
    expect(d.filter((r) => r.kind === 'removed').map((r) => r.old?.text)).toEqual(['John hides the case.'])
  })
})
