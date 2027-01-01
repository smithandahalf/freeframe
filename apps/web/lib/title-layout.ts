import { DEFAULT_LOOK, lookFor, type CardBox, type Look, type TitlesDoc } from './titles'

export function cardCount(doc: TitlesDoc, id: string) {
  let count = 0
  for (const section of doc.sections) {
    if (section.kind === 'end_crawl') continue
    for (const card of section.items) if (lookFor(doc, section, card).id === id) count++
  }
  return count
}

export function separateLook(doc: TitlesDoc, sectionId: string, cardId: string, look: Look, id: string): TitlesDoc {
  const section = doc.sections.find(s => s.id === sectionId)
  const card = section?.items.find(i => i.id === cardId)
  if (!section || section.kind === 'end_crawl' || !card) return doc
  // The first look doubles as the default for every unassigned card and the crawl.
  const defaults = doc.looks.length ? doc.looks : [DEFAULT_LOOK]
  const label = card.names[0] || card.role || 'Card'
  const copy = {...look, id, name: label + ' · ' + look.name}
  return {...doc, looks: [...defaults, copy], sections: doc.sections.map(s => s !== section ? s : {
    ...s, items: s.items.map(i => i === card ? {...i, look: id} : i),
  })}
}

// drawCard returns the unrotated bounds relative to the anchor, in canvas pixels.
export function titleBounds(look: Look, box: CardBox, width: number, height: number) {
  const angle = (look.rotate ?? 0) * Math.PI / 180
  let margin = Infinity
  for (const x of [box.left, box.right]) for (const y of [box.top, box.bottom]) {
    const u = look.x / 100 + (x * Math.cos(angle) - y * Math.sin(angle)) / width
    const v = look.y / 100 + (x * Math.sin(angle) + y * Math.cos(angle)) / height
    margin = Math.min(margin, u, v, 1 - u, 1 - v)
  }
  return margin < -1e-9 ? 'Outside frame' : margin < 0.1 - 1e-9 ? 'Outside 10% guide' : 'Inside 10% guide'
}

export type LookScope = 'credit' | 'group' | 'all' | 'crawl'

export function applyTitleLook(doc: TitlesDoc, look: string, scope: LookScope, sectionId?: string, itemId?: string): TitlesDoc {
  if (!doc.looks.some(l => l.id === look)) return doc
  if (scope === 'crawl') return { ...doc, crawl: { ...doc.crawl, look } }
  return { ...doc, sections: doc.sections.map(section => {
    if (section.kind === 'end_crawl' || (scope !== 'all' && section.id !== sectionId)) return section
    if (scope === 'credit') {
      return { ...section, items: section.items.map(item => item.id === itemId ? { ...item, look } : item) }
    }
    // Let every card inherit the new group default, including previously styled cards.
    return { ...section, look, items: section.items.map(item => item.look ? { ...item, look: null } : item) }
  }) }
}
