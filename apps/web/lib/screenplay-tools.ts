/**
 * Writing tools for the screenplay editor (fork): scenes as blocks (for
 * index cards, moving and omitting), find and replace, reports, and comparing
 * two drafts.
 */
import { displayNumbers, newElementId, shown, type ScreenplayDoc, type ScriptElement } from '@/lib/screenplay'

// ── scenes ──────────────────────────────────────────────────────────────────

export interface SceneBlock {
  /** Index of the heading (or 0 for anything before the first heading). */
  start: number
  /** Index after its last element. */
  end: number
  heading: ScriptElement | null
}

export function sceneBlocks(elements: ScriptElement[]): SceneBlock[] {
  const out: SceneBlock[] = []
  elements.forEach((e, i) => {
    if (e.type === 'scene') out.push({ start: i, end: elements.length, heading: e })
    else if (!out.length) out.push({ start: 0, end: elements.length, heading: null })
  })
  for (let k = 0; k < out.length - 1; k++) out[k].end = out[k + 1].start
  return out
}

/** Move scene `from` (block index) to sit before block `to` (or at the end
 *  when `to` equals the number of blocks). */
export function moveScene(elements: ScriptElement[], from: number, to: number): ScriptElement[] {
  const blocks = sceneBlocks(elements)
  if (from === to || from + 1 === to || from < 0 || from >= blocks.length) return elements
  const parts = blocks.map((b) => elements.slice(b.start, b.end))
  const [moved] = parts.splice(from, 1)
  parts.splice(to > from ? to - 1 : to, 0, moved)
  return parts.flat()
}

/** Elements hidden because their scene is omitted (the heading stays). */
export function omittedBody(elements: ScriptElement[]): Set<number> {
  const out = new Set<number>()
  let omitted = false
  elements.forEach((e, i) => {
    if (e.type === 'scene') omitted = !!e.omitted
    else if (omitted) out.add(i)
  })
  return out
}

/** The script as it prints and exports: an omitted scene is its heading
 *  alone, reading OMITTED, keeping its number. */
export function withoutOmitted(doc: ScreenplayDoc): ScreenplayDoc {
  const hide = omittedBody(doc.elements)
  return {
    ...doc,
    elements: doc.elements
      .filter((_, i) => !hide.has(i))
      .map((e) => (e.type === 'scene' && e.omitted ? { ...e, text: 'OMITTED' } : e)),
  }
}

// ── find and replace ────────────────────────────────────────────────────────

export interface FindOptions {
  caseSensitive: boolean
  wholeWord: boolean
  /** Only character cues (renaming a character). */
  cuesOnly: boolean
}

export interface Match {
  index: number
  id: string
  from: number
  to: number
}

function pattern(query: string, o: FindOptions) {
  const esc = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(o.wholeWord ? `\\b${esc}\\b` : esc, o.caseSensitive ? 'g' : 'gi')
}

export function findMatches(elements: ScriptElement[], query: string, o: FindOptions): Match[] {
  if (!query) return []
  const re = pattern(query, o)
  const out: Match[] = []
  elements.forEach((e, i) => {
    if (o.cuesOnly && e.type !== 'character') return
    for (const m of e.text.matchAll(re)) out.push({ index: i, id: e.id, from: m.index ?? 0, to: (m.index ?? 0) + m[0].length })
  })
  return out
}

export function replaceAll(elements: ScriptElement[], query: string, by: string, o: FindOptions): { elements: ScriptElement[]; count: number } {
  if (!query) return { elements, count: 0 }
  let count = 0
  const re = pattern(query, o)
  const next = elements.map((e) => {
    if (o.cuesOnly && e.type !== 'character') return e
    const text = e.text.replace(re, () => {
      count++
      return by
    })
    return text === e.text ? e : { ...e, text }
  })
  return { elements: next, count }
}

export function replaceOne(elements: ScriptElement[], m: Match, by: string): ScriptElement[] {
  return elements.map((e) => (e.id === m.id ? { ...e, text: e.text.slice(0, m.from) + by + e.text.slice(m.to) } : e))
}

// ── reports ─────────────────────────────────────────────────────────────────

export const cueName = (text: string) => text.trim().toUpperCase().replace(/\s*\(.*$/, '').replace(/\s*\^$/, '')

const HEAD = /^(INT\.?\/EXT|EXT\.?\/INT|I\/E|INT|EXT|EST)[. ]+(.*?)(?:\s+-\s+(.*))?$/i

export function parseHeading(text: string) {
  const m = HEAD.exec(text.trim())
  if (!m) return { ie: '', location: text.trim().toUpperCase(), time: '' }
  return { ie: m[1].toUpperCase().replace(/\.$/, ''), location: (m[2] || '').trim().toUpperCase(), time: (m[3] || '').trim().toUpperCase() }
}

export interface SceneReport {
  number: string
  heading: string
  ie: string
  location: string
  time: string
  /** Length in eighths of a page (rough: 55 lines a page). */
  eighths: number
  characters: string[]
  omitted: boolean
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length

export function reports(doc: ScreenplayDoc) {
  const nums = displayNumbers(doc)
  const scenes: SceneReport[] = []
  const chars = new Map<string, { name: string; speeches: number; words: number; scenes: Set<string>; first: string }>()
  const locs = new Map<string, { location: string; scenes: number; ie: Set<string>; times: Set<string> }>()
  for (const b of sceneBlocks(doc.elements)) {
    if (!b.heading) continue
    const h = parseHeading(b.heading.text)
    const number = nums.get(b.start) ?? ''
    const body = doc.elements.slice(b.start + 1, b.end)
    const lines = body.reduce((n, e) => n + Math.max(1, Math.ceil(shown(e).length / (e.type === 'dialogue' ? 35 : 61))) + 1, 2)
    const who = new Set<string>()
    let speaker = ''
    for (const e of body) {
      if (e.type === 'character') {
        speaker = cueName(e.text)
        if (!speaker) continue
        who.add(speaker)
        const c = chars.get(speaker) ?? { name: speaker, speeches: 0, words: 0, scenes: new Set<string>(), first: number }
        c.speeches++
        c.scenes.add(number)
        chars.set(speaker, c)
      } else if (e.type === 'dialogue' && speaker) {
        const c = chars.get(speaker)
        if (c) c.words += words(e.text)
      } else if (e.type !== 'parenthetical') speaker = ''
    }
    scenes.push({
      number, heading: b.heading.text.toUpperCase(), ...h,
      eighths: Math.max(1, Math.round((lines / 55) * 8)), characters: Array.from(who), omitted: !!b.heading.omitted,
    })
    if (h.location) {
      const l = locs.get(h.location) ?? { location: h.location, scenes: 0, ie: new Set<string>(), times: new Set<string>() }
      l.scenes++
      if (h.ie) l.ie.add(h.ie)
      if (h.time) l.times.add(h.time)
      locs.set(h.location, l)
    }
  }
  return {
    scenes,
    characters: Array.from(chars.values())
      .map((c) => ({ name: c.name, speeches: c.speeches, words: c.words, scenes: c.scenes.size, first: c.first }))
      .sort((a, b) => b.speeches - a.speeches),
    locations: Array.from(locs.values())
      .map((l) => ({ location: l.location, scenes: l.scenes, ie: Array.from(l.ie).join(', '), times: Array.from(l.times).join(', ') }))
      .sort((a, b) => b.scenes - a.scenes),
  }
}

export function toCsv(rows: (string | number)[][]) {
  return rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n') + '\r\n'
}

// ── comparing drafts ────────────────────────────────────────────────────────

export type DiffRow = { kind: 'same' | 'added' | 'removed' | 'changed'; old?: ScriptElement; new?: ScriptElement }

const sig = (e: ScriptElement) => `${e.type}\u0000${e.text.trim()}`

/** Element-by-element changes from `a` (older) to `b`: a longest common run
 *  of identical elements; neighbours that differ in the same place pair up as
 *  "changed". */
export function diffDrafts(a: ScriptElement[], b: ScriptElement[]): DiffRow[] {
  const n = a.length
  const m = b.length
  if (n * m > 4_000_000) {
    // Too long for the table: compare by element id instead.
    const old = new Map(a.map((e) => [e.id, e]))
    const seen = new Set<string>()
    const rows: DiffRow[] = b.map((e) => {
      const o = old.get(e.id)
      if (o) seen.add(e.id)
      return !o ? { kind: 'added', new: e } : sig(o) === sig(e) ? { kind: 'same', old: o, new: e } : { kind: 'changed', old: o, new: e }
    })
    return [...rows, ...a.filter((e) => !seen.has(e.id)).map((e) => ({ kind: 'removed' as const, old: e }))]
  }
  const A = a.map(sig)
  const B = b.map(sig)
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const raw: DiffRow[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (A[i] === B[j]) raw.push({ kind: 'same', old: a[i++], new: b[j++] })
    else if (dp[i + 1][j] >= dp[i][j + 1]) raw.push({ kind: 'removed', old: a[i++] })
    else raw.push({ kind: 'added', new: b[j++] })
  }
  while (i < n) raw.push({ kind: 'removed', old: a[i++] })
  while (j < m) raw.push({ kind: 'added', new: b[j++] })
  // A removal followed by an addition of the same kind of element: a change.
  const out: DiffRow[] = []
  for (let k = 0; k < raw.length; k++) {
    const r = raw[k]
    const nx = raw[k + 1]
    if (r.kind === 'removed' && nx?.kind === 'added' && r.old!.type === nx.new!.type) {
      out.push({ kind: 'changed', old: r.old, new: nx.new })
      k++
    } else out.push(r)
  }
  return out
}

export function newNoteId() {
  return newElementId()
}

/** Word-level changes inside one changed line: which words of the old and the
 *  new text are not in both (fork). Long lines fall back to whole-line. */
export function wordDiff(a: string, b: string): { old: { t: string; gone: boolean }[]; new: { t: string; added: boolean }[] } {
  const A = a.split(/(\s+)/)
  const B = b.split(/(\s+)/)
  if (A.length * B.length > 250_000) return { old: [{ t: a, gone: true }], new: [{ t: b, added: true }] }
  const dp: Uint32Array[] = Array.from({ length: A.length + 1 }, () => new Uint32Array(B.length + 1))
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const old: { t: string; gone: boolean }[] = []
  const nw: { t: string; added: boolean }[] = []
  let i = 0
  let j = 0
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) {
      old.push({ t: A[i++], gone: false })
      nw.push({ t: B[j++], added: false })
    } else if (dp[i + 1][j] >= dp[i][j + 1]) old.push({ t: A[i++], gone: !/^\s+$/.test(A[i - 1]) })
    else nw.push({ t: B[j++], added: !/^\s+$/.test(B[j - 1]) })
  }
  while (i < A.length) old.push({ t: A[i++], gone: true })
  while (j < B.length) nw.push({ t: B[j++], added: true })
  return { old, new: nw }
}
