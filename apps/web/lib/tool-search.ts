import type { ScriptElement } from './screenplay'

export function matchWords(query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return () => true
  return (fields: unknown[]) => {
    const text = fields.join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  }
}

export function sceneMatches(elements: ScriptElement[], numbers: Map<number,string>, query: string) {
  const match = matchWords(query)
  const result = new Set<number>()
  let index = -1
  let fields: string[] = []
  function finish() {
    if (index >= 0 && match(fields)) result.add(index)
  }
  elements.forEach((el,i) => {
    if (el.type === 'scene') {
      finish()
      index = i
      fields = [numbers.get(i) ?? '', el.synopsis ?? '', el.lane ?? '', el.omitted ? 'omitted' : '']
    }
    fields.push(el.text)
  })
  finish()
  return result
}

export function visiblePicks(items: {id:string}[], ids: string[]) {
  const available = new Set(items.map(item=>item.id))
  return [...new Set(ids)].filter(id=>available.has(id))
}
