import { expect, it } from 'vitest'
import { DEFAULT_LOOK, lookFor, type TitlesDoc } from '../titles'
import { applyTitleLook, cardCount, separateLook, titleBounds } from '../title-layout'

it('isolates a card without changing the inherited style or crawl, even in an empty palette', () => {
  const items = ['one','two'].map(id => ({id,role:'',names:[id]}))
  const doc: TitlesDoc = {sections:[{kind:'opening',id:'a',name:'Opening',items}],looks:[],crawl:{seconds:30}}
  const next = separateLook(doc,'a','one',{...DEFAULT_LOOK,size:90},'copy')
  const s = next.sections[0]
  expect(lookFor(next,s,s.items[0]).size).toBe(90)
  expect(lookFor(next,s,s.items[1])).toEqual(DEFAULT_LOOK)
  expect(next.looks[0]).toEqual(DEFAULT_LOOK)
  expect(cardCount(next,'copy')).toBe(1)
  expect(doc.looks).toHaveLength(0)
  expect(doc.sections[0].items[0]).not.toHaveProperty('look')
  expect(separateLook(doc,'a','missing',DEFAULT_LOOK,'x')).toBe(doc)
})

it('measures the guide after rotation and flags clipping', () => {
  const box = {left:-390,right:390,top:-20,bottom:20}
  expect(titleBounds(DEFAULT_LOOK,box,1280,720)).toBe('Inside 10% guide')
  expect(titleBounds({...DEFAULT_LOOK,x:35},box,1280,720)).toBe('Outside 10% guide')
  expect(titleBounds({...DEFAULT_LOOK,rotate:90},box,1280,720)).toBe('Outside frame')
})

it('includes the exact right guide in the safe area', () => {
  expect(titleBounds({...DEFAULT_LOOK,x:90},{left:-100,right:0,top:-10,bottom:10},1280,720)).toBe('Inside 10% guide')
})

it('applies a shuffled look at the chosen scope without changing text, pins or the separate crawl', () => {
  const item = { id: 'one', names: ['Sam'], role: 'Editor', look: 'custom', still: { asset_id: 'a', version_id: 'v', t: 3 } }
  const doc: TitlesDoc = {
    looks: ['base','custom','new'].map(id => ({ ...DEFAULT_LOOK, id })),
    crawl: { seconds: 45, look: 'base' },
    sections: [
      { kind: 'opening', id: 's', name: 'Opening', items: [item, { ...item, id: 'two' }] },
      { kind: 'other', id: 't', name: 'Other', items: [item] },
      { kind: 'end_crawl', id: 'u', name: 'End', items: [item] },
    ],
  }
  const credit = applyTitleLook(doc, 'new', 'credit', 's', 'one')
  expect(cardCount(credit, 'new')).toBe(1)
  const group = applyTitleLook(doc, 'new', 'group', 's')
  expect(cardCount(group, 'new')).toBe(2)
  expect(group.sections[1]).toBe(doc.sections[1])
  const all = applyTitleLook(doc, 'new', 'all')
  expect(cardCount(all, 'new')).toBe(3)
  expect(all.sections[0].items[0]).toEqual({ ...item, look: null })
  expect(all.sections[2]).toBe(doc.sections[2])
  expect(all.crawl).toBe(doc.crawl)
  expect(applyTitleLook(doc, 'new', 'crawl')).toEqual({ ...doc, crawl: { seconds: 45, look: 'new' } })
  expect(applyTitleLook(doc, 'missing', 'all')).toBe(doc)
  expect(cardCount(doc, 'custom')).toBe(3)
})
