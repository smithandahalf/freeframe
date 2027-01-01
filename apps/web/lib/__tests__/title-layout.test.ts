import { expect, it } from 'vitest'
import { DEFAULT_LOOK, lookFor, type TitlesDoc } from '../titles'
import { cardCount, separateLook, titleBounds } from '../title-layout'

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
