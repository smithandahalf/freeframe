import { describe, expect, it } from 'vitest'
import { asciiText, emptyDoc, scriptSyncName, toScriptSync, type ScreenplayDoc, type ScriptElement } from '@/lib/screenplay'

const el = (type: ScriptElement['type'], text: string, num?: string): ScriptElement => ({ id: Math.random().toString(36), type, text, num })

function doc(): ScreenplayDoc {
  const d = emptyDoc('The Long Night')
  d.elements = [
    el('scene', 'INT. DINER - NIGHT'),
    el('action', 'Rain against the glass. Maya waits, stirring a cup of coffee that went cold an hour ago.'),
    el('character', 'Maya'),
    el('dialogue', 'You said you’d be here at nine — you weren’t.'),
    el('transition', 'CUT TO:'),
    el('scene', 'EXT. PIER - DAY'),
    el('character', 'John'),
    el('parenthetical', 'quietly'),
    el('dialogue', 'Nobody finds it here.'),
  ]
  return d
}

describe('toScriptSync', () => {
  it('lays the script out by indent, in ASCII, with CRLF', () => {
    const txt = toScriptSync(doc())
    const lines = txt.split('\r\n')
    expect(txt).not.toMatch(/[^\x09\x0A\x0D\x20-\x7E]/)
    expect(lines[0]).toMatch(/^1 {5}INT\. DINER - NIGHT +1$/)
    expect(lines).toContain(`${' '.repeat(6)}Rain against the glass. Maya waits, stirring a cup of coffee`)
    expect(lines).toContain(`${' '.repeat(28)}MAYA`)
    expect(lines).toContain(`${' '.repeat(16)}You said you'd be here at nine --`)
    expect(lines).toContain(`${' '.repeat(22)}(quietly)`)
    expect(lines.some((l) => /^ {40,}CUT TO:$/.test(l))).toBe(true)
  })

  it('exports only the chosen scenes', () => {
    const txt = toScriptSync(doc(), new Set([5]))
    expect(txt).toContain('EXT. PIER - DAY')
    expect(txt).not.toContain('DINER')
    expect(txt.startsWith('2     EXT. PIER')).toBe(true)
  })

  it('names files the way Avid takes them', () => {
    expect(scriptSyncName('The Long Night: Final Shooting Draft “Blue”', ' Sc 1-4').length).toBeLessThan(32)
    expect(asciiText('Café… “hi”')).toBe('Cafe... "hi"')
  })
})
