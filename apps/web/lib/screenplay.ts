'use client'

/**
 * Screenplays written in FreeFrame (fork): the element types and what
 * Enter / Tab do between them, page counting (as services/screenplay_text.py
 * does on the API), and Fountain / Final Draft (.fdx) import and export.
 */
import { api } from '@/lib/api'

export type ElementType = 'scene' | 'action' | 'character' | 'parenthetical' | 'dialogue' | 'transition' | 'shot'

export interface ScriptElement {
  id: string
  type: ElementType
  text: string
  /** The revision colour it was last changed in (asterisked when printed). */
  rev?: string | null
  /** A locked scene number (12, 12A…); scene headings only. */
  num?: string | null
}

export interface TitlePage {
  title: string
  credit: string
  author: string
  source: string
  contact: string
  draft: string
}

export interface ScreenplayDoc {
  title_page: TitlePage
  elements: ScriptElement[]
  /** Revision mode: changes are marked in this colour. */
  revision?: { on: boolean; color: string; date?: string } | null
  /** Scene numbers locked: new scenes get 12A, 12B… */
  locked?: boolean
}

/** The standard order of revision colours. */
export const REV_COLORS: { name: string; hex: string }[] = [
  { name: 'White', hex: '#ffffff' },
  { name: 'Blue', hex: '#9ec5ff' },
  { name: 'Pink', hex: '#ffb3d1' },
  { name: 'Yellow', hex: '#fff59d' },
  { name: 'Green', hex: '#a5e8a5' },
  { name: 'Goldenrod', hex: '#f1c75b' },
  { name: 'Buff', hex: '#f0dcb4' },
  { name: 'Salmon', hex: '#ffa58a' },
  { name: 'Cherry', hex: '#e8798f' },
  { name: 'Tan', hex: '#d2b48c' },
]

export function revHex(name: string | null | undefined) {
  return REV_COLORS.find((c) => c.name === name)?.hex ?? '#ffffff'
}

/** Mark what changed between two element lists in the revision colour. */
export function markRevisions(prev: ScriptElement[], next: ScriptElement[], color: string): ScriptElement[] {
  const before = new Map(prev.map((e) => [e.id, e]))
  return next.map((e) => {
    const b = before.get(e.id)
    const changed = !b || b.text !== e.text || b.type !== e.type
    return changed && e.rev !== color && (e.text.trim() || !b) ? { ...e, rev: color } : e
  })
}

function nextLetter(num: string) {
  const m = /^(\d*)([A-Z]*)$/.exec(num)
  if (!m) return `${num}A`
  const letters = m[2]
  if (!letters) return `${m[1]}A`
  const last = letters[letters.length - 1]
  return last === 'Z' ? `${m[1]}${letters}A` : `${m[1]}${letters.slice(0, -1)}${String.fromCharCode(last.charCodeAt(0) + 1)}`
}

/** Locked numbering: give every scene heading a number, the new ones
 *  after the one before (12 → 12A → 12B), A1, B1… before the first. */
export function lockNumbers(elements: ScriptElement[], fresh = false): ScriptElement[] {
  let n = 0
  let prevNum: string | null = null
  let leading = 0
  return elements.map((e) => {
    if (e.type !== 'scene') return e
    if (fresh) {
      n += 1
      return { ...e, num: String(n) }
    }
    if (e.num) {
      prevNum = e.num
      return e
    }
    let num: string
    if (prevNum === null) {
      leading += 1
      num = `${String.fromCharCode(64 + Math.min(26, leading))}1`
    } else num = nextLetter(prevNum)
    prevNum = num
    return { ...e, num }
  })
}

/** The number to show for each scene heading, by element index. */
export function displayNumbers(doc: Pick<ScreenplayDoc, 'elements' | 'locked'>) {
  const out = new Map<number, string>()
  let n = 0
  doc.elements.forEach((e, i) => {
    if (e.type !== 'scene') return
    n += 1
    out.set(i, doc.locked && e.num ? e.num : String(n))
  })
  return out
}

export interface ScreenplaySummary {
  id: string
  project_id: string
  title: string
  pages: number
  scenes: number
  updated_at: string | null
}

export interface ScreenplayFull extends ScreenplaySummary {
  doc: ScreenplayDoc
  rev: number
}

export interface ScreenplayVersion {
  id: string
  label: string
  created_at: string | null
  pages: number
}

export const ELEMENTS: { type: ElementType; label: string; key: string }[] = [
  { type: 'scene', label: 'Scene heading', key: '1' },
  { type: 'action', label: 'Action', key: '2' },
  { type: 'character', label: 'Character', key: '3' },
  { type: 'parenthetical', label: 'Parenthetical', key: '4' },
  { type: 'dialogue', label: 'Dialogue', key: '5' },
  { type: 'transition', label: 'Transition', key: '6' },
  { type: 'shot', label: 'Shot', key: '7' },
]

/** What Enter makes after each element. */
export const NEXT: Record<ElementType, ElementType> = {
  scene: 'action',
  action: 'action',
  character: 'dialogue',
  parenthetical: 'dialogue',
  dialogue: 'action',
  transition: 'scene',
  shot: 'action',
}

/** Tab on an element: the usual next choice (Final Draft / WriterDuet style). */
export const TAB: Record<ElementType, ElementType> = {
  action: 'character',
  character: 'transition',
  transition: 'scene',
  scene: 'action',
  dialogue: 'parenthetical',
  parenthetical: 'dialogue',
  shot: 'action',
}

export const UPPER: Set<ElementType> = new Set(['scene', 'character', 'transition', 'shot'])

export function newElementId() {
  return Math.random().toString(36).slice(2, 12)
}

export function emptyDoc(title = 'Untitled'): ScreenplayDoc {
  return {
    title_page: { title, credit: 'Written by', author: '', source: '', contact: '', draft: '' },
    elements: [{ id: newElementId(), type: 'scene', text: '' }],
  }
}

export function shown(el: Pick<ScriptElement, 'type' | 'text'>) {
  let t = el.text
  if (UPPER.has(el.type)) t = t.toUpperCase()
  if (el.type === 'parenthetical' && t.trim() && !t.trim().startsWith('(')) t = `(${t.trim()})`
  return t
}

// ── Pages (12 pt Courier, US Letter, ~55 lines a page) ───────────────────

export const LINES_PER_PAGE = 55
const WIDTH: Record<ElementType, number> = {
  scene: 61, action: 61, shot: 61, transition: 61, character: 38, parenthetical: 25, dialogue: 35,
}

function wrapCount(text: string, width: number) {
  let n = 0
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean)
    if (!words.length) {
      n += 1
      continue
    }
    let line = 0
    let lines = 1
    for (const w of words) {
      const len = Math.min(w.length, width)
      if (line === 0) line = len
      else if (line + 1 + len <= width) line += 1 + len
      else {
        lines += 1
        line = len
      }
    }
    n += lines
  }
  return Math.max(1, n)
}

function spaceBefore(prev: ElementType | null, type: ElementType) {
  if (prev === null) return 0
  if ((type === 'parenthetical' || type === 'dialogue') && (prev === 'character' || prev === 'parenthetical' || prev === 'dialogue')) return 0
  if (type === 'scene') return 2
  return 1
}

/** The page each element starts on (1-based), and the page count. */
export function paginate(elements: ScriptElement[]): { pageOf: number[]; pages: number } {
  const pageOf: number[] = []
  let page = 1
  let used = 0
  let prev: ElementType | null = null
  for (const el of elements) {
    const body = wrapCount(shown(el), WIDTH[el.type])
    const gap = spaceBefore(prev, el.type)
    if (used > 0 && used + gap + body > LINES_PER_PAGE) {
      page += 1
      used = body
    } else used += gap + body
    pageOf.push(page)
    prev = el.type
  }
  return { pageOf, pages: elements.length ? page : 0 }
}

/** Scene numbers, by element index. */
export function sceneNumbers(elements: ScriptElement[]) {
  const out = new Map<number, number>()
  let n = 0
  elements.forEach((e, i) => {
    if (e.type === 'scene') out.set(i, ++n)
  })
  return out
}

// ── Fountain ─────────────────────────────────────────────────────────────

const HEADING = /^(INT|EXT|EST|INT\.?\/EXT|I\/E)[ .]/i

export function toFountain(doc: ScreenplayDoc): string {
  const tp = doc.title_page
  const head = [
    tp.title && `Title: ${tp.title}`,
    tp.credit && `Credit: ${tp.credit}`,
    tp.author && `Author: ${tp.author}`,
    tp.source && `Source: ${tp.source}`,
    tp.draft && `Draft date: ${tp.draft}`,
    tp.contact && `Contact: ${tp.contact.replace(/\n/g, '\n    ')}`,
  ].filter(Boolean)
  const out: string[] = head.length ? [head.join('\n'), ''] : []
  let prev: ElementType | null = null
  for (const el of doc.elements) {
    const t = shown(el).trim()
    const joined = prev === 'character' || prev === 'parenthetical' || (prev === 'dialogue' && el.type === 'parenthetical')
    if (!joined && out.length) out.push('')
    switch (el.type) {
      case 'scene': {
        const num = doc.locked && el.num ? ` #${el.num}#` : ''
        out.push((HEADING.test(t) ? t : `.${t}`) + num)
        break
      }
      case 'character':
        out.push(/[a-z]/.test(t) ? `@${t}` : t)
        break
      case 'transition':
        out.push(t.endsWith('TO:') ? t : `> ${t}`)
        break
      case 'shot':
      case 'action':
        out.push(/^[A-Z0-9 .'-]+$/.test(t) && t.length < 40 ? `!${t}` : t)
        break
      default:
        out.push(t)
    }
    prev = el.type
  }
  return out.join('\n') + '\n'
}

export function fromFountain(src: string): ScreenplayDoc {
  const text = src
    .replace(/\r\n?/g, '\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\[\[[\s\S]*?\]\]/g, '')
  const lines = text.split('\n')
  const doc = emptyDoc('Untitled')
  doc.elements = []
  let i = 0
  // Title page: "Key: value" lines up to the first blank line.
  if (/^[A-Za-z ]+:/.test(lines[0] ?? '')) {
    let key = ''
    for (; i < lines.length && lines[i].trim() !== ''; i++) {
      const m = /^([A-Za-z ]+):\s*(.*)$/.exec(lines[i])
      if (m) {
        key = m[1].toLowerCase().trim()
        setTitle(doc.title_page, key, m[2].trim())
      } else if (key) setTitle(doc.title_page, key, lines[i].trim(), true)
    }
  }
  // Blocks separated by blank lines.
  const blocks: string[][] = []
  let cur: string[] = []
  for (; i < lines.length; i++) {
    const l = lines[i]
    if (l.trim() === '') {
      if (cur.length) blocks.push(cur)
      cur = []
    } else cur.push(l)
  }
  if (cur.length) blocks.push(cur)
  const add = (type: ElementType, t: string) => doc.elements.push({ id: newElementId(), type, text: t.trim() })
  for (const b of blocks) {
    const first = b[0].trim()
    if (/^={3,}$/.test(first) || first.startsWith('#') || first.startsWith('=')) continue
    if (b.length === 1 && ((first.startsWith('.') && !first.startsWith('..')) || HEADING.test(first))) {
      const m = /^(.*?)\s*#([^#]+)#$/.exec(first)
      const heading = (m ? m[1] : first).replace(/^\.(?!\.)/, '')
      add('scene', heading)
      if (m) {
        doc.elements[doc.elements.length - 1].num = m[2].trim()
        doc.locked = true
      }
    }
    else if (b.length === 1 && first.startsWith('>') && !first.endsWith('<')) add('transition', first.slice(1))
    else if (b.length === 1 && /^[A-Z0-9 .'-]+TO:$/.test(first)) add('transition', first)
    else if (first.startsWith('!')) add('action', [first.slice(1), ...b.slice(1)].join('\n'))
    else if (b.length > 1 && (first.startsWith('@') || isCue(first))) {
      add('character', first.replace(/^@/, '').replace(/\s*\^$/, ''))
      let dialogue: string[] = []
      const flush = () => {
        if (dialogue.length) add('dialogue', dialogue.join('\n'))
        dialogue = []
      }
      for (const l of b.slice(1)) {
        const t = l.trim()
        if (t.startsWith('(') && t.endsWith(')')) {
          flush()
          add('parenthetical', t)
        } else dialogue.push(t)
      }
      flush()
    } else add('action', b.map((l) => l.replace(/^>\s*(.*?)\s*<$/, '$1')).join('\n'))
  }
  if (!doc.elements.length) doc.elements.push({ id: newElementId(), type: 'scene', text: '' })
  return doc
}

function isCue(line: string) {
  const base = line.replace(/\s*\([^)]*\)\s*$/, '').replace(/\s*\^$/, '').trim()
  return !!base && base === base.toUpperCase() && /[A-Z]/.test(base) && base.length <= 40 && !HEADING.test(base)
}

function setTitle(tp: TitlePage, key: string, value: string, append = false) {
  const field: keyof TitlePage | null =
    key === 'title' ? 'title' : key === 'credit' ? 'credit' : key === 'author' || key === 'authors' ? 'author'
      : key === 'source' ? 'source' : key === 'contact' ? 'contact' : key.startsWith('draft') ? 'draft' : null
  if (!field) return
  tp[field] = append && tp[field] ? `${tp[field]}\n${value}` : value
}

// ── Final Draft (.fdx) ───────────────────────────────────────────────────

const FDX_TYPES: Record<ElementType, string> = {
  scene: 'Scene Heading', action: 'Action', character: 'Character', parenthetical: 'Parenthetical',
  dialogue: 'Dialogue', transition: 'Transition', shot: 'Shot',
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function toFdx(doc: ScreenplayDoc): string {
  const paras = doc.elements
    .map((e) => {
      const num = doc.locked && e.type === 'scene' && e.num ? ` Number="${esc(e.num)}"` : ''
      return `    <Paragraph${num} Type="${FDX_TYPES[e.type]}">\n      <Text>${esc(shown(e))}</Text>\n    </Paragraph>`
    })
    .join('\n')
  const tp = doc.title_page
  const tpLines = [tp.title.toUpperCase(), '', tp.credit, '', tp.author, tp.source && '', tp.source].filter((x) => x !== undefined) as string[]
  const titlePage = tpLines
    .map((t) => `      <Paragraph Alignment="Center" Type="Action">\n        <Text>${esc(t)}</Text>\n      </Paragraph>`)
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<FinalDraft DocumentType="Script" Template="No" Version="5">
  <Content>
${paras}
  </Content>
  <TitlePage>
    <Content>
${titlePage}
    </Content>
  </TitlePage>
</FinalDraft>
`
}

export function fromFdx(xml: string): ScreenplayDoc {
  const dom = new DOMParser().parseFromString(xml, 'application/xml')
  const doc = emptyDoc('Untitled')
  doc.elements = []
  const byName = Object.fromEntries(Object.entries(FDX_TYPES).map(([k, v]) => [v.toLowerCase(), k as ElementType]))
  const content = dom.querySelector('FinalDraft > Content')
  for (const p of Array.from(content?.querySelectorAll(':scope > Paragraph') ?? [])) {
    const type = byName[(p.getAttribute('Type') ?? '').toLowerCase()] ?? 'action'
    const text = Array.from(p.querySelectorAll('Text')).map((t) => t.textContent ?? '').join('')
    const num = type === 'scene' ? p.getAttribute('Number') : null
    doc.elements.push({ id: newElementId(), type, text, ...(num ? { num } : {}) })
    if (num) doc.locked = true
  }
  const tp = Array.from(dom.querySelectorAll('TitlePage Paragraph Text')).map((t) => (t.textContent ?? '').trim()).filter(Boolean)
  if (tp[0]) doc.title_page.title = tp[0]
  if (tp[1]) doc.title_page.credit = tp[1]
  if (tp[2]) doc.title_page.author = tp[2]
  if (!doc.elements.length) doc.elements.push({ id: newElementId(), type: 'scene', text: '' })
  return doc
}

export function importScreenplay(name: string, text: string): ScreenplayDoc {
  const doc = /\.fdx$/i.test(name) || text.trimStart().startsWith('<?xml') ? fromFdx(text) : fromFountain(text)
  if (!doc.title_page.title || doc.title_page.title === 'Untitled') doc.title_page.title = name.replace(/\.[^.]+$/, '')
  return doc
}

export function downloadText(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    a.remove()
    URL.revokeObjectURL(url)
  }, 0)
}

export function saveScreenplay(id: string, doc: ScreenplayDoc, rev: number, title?: string) {
  return api.put<{ rev: number }>(`/screenplays/${id}`, { doc, rev, title })
}
