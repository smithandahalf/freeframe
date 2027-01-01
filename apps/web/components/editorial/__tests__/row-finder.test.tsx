import { expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { findRows, RowFinder } from '../row-finder'
import { sceneMatches, visiblePicks } from '@/lib/tool-search'

const rows = [['Door','Opening'],['Light','Ending'],['Door','Ending']]
const source = {count:rows.length,fields:(i:number)=>rows[i],target:(i:number)=>'#row-'+i}

it('matches across fields and jumps to a numbered row without treating it as text',()=>{
  expect(findRows(source,'ENDING door')).toEqual([2])
  expect(findRows(source,'#2')).toEqual([1])
  expect(findRows(source,'#4')).toEqual([])
  expect(findRows(source,'  ')).toEqual([])
})

it('wraps in both directions and reveals rows without triggering playback',async()=>{
  const list=document.createElement('div')
  list.innerHTML='<button id="row-0"></button><button id="row-2"></button>'
  list.scrollTo=vi.fn()
  list.onclick=vi.fn()
  const load=vi.fn()
  render(<RowFinder source={{...source,load}} list={{current:list}}/>)
  fireEvent.click(screen.getByRole('button',{name:'Find in list'}))
  const search=screen.getByRole('searchbox')
  fireEvent.change(search,{target:{value:'door'}})
  fireEvent.keyDown(search,{key:'Enter',shiftKey:true})
  expect(load).toHaveBeenLastCalledWith(2)
  fireEvent.keyDown(search,{key:'Enter'})
  expect(load).toHaveBeenLastCalledWith(0)
  await waitFor(()=>expect(list.scrollTo).toHaveBeenCalled())
  expect(list.onclick).not.toHaveBeenCalled()
  fireEvent.keyDown(search,{key:'Escape'})
  expect(screen.queryByRole('searchbox')).toBeNull()
})

it('keeps script searches inside a scene and supports locked numbers and synopsis',()=>{
  const els = [
    {id:'a',type:'scene' as const,text:'Kitchen',synopsis:'Last chance'},
    {id:'b',type:'character' as const,text:'Sam'},
    {id:'c',type:'dialogue' as const,text:'The door is open.'},
    {id:'d',type:'scene' as const,text:'Lake'},
  ]
  const numbers=new Map([[0,'12A'],[3,'13']])
  expect([...sceneMatches(els,numbers,'12a sam chance door')]).toEqual([0])
  expect(sceneMatches(els,numbers,'lake door').size).toBe(0)
})

it('excludes hidden and duplicate sounds from a bulk action',()=>{
  expect(visiblePicks([{id:'b'}],['a','b','b'])).toEqual(['b'])
})

it('reveals a distant row again when the virtual placeholder is replaced',async()=>{
  const list=document.createElement('div')
  list.innerHTML='<div id="row-0" aria-hidden="true"></div>'
  const scroll=vi.fn(()=>{list.innerHTML='<div id="row-0"></div>'})
  list.scrollTo=scroll
  render(<RowFinder source={source} list={{current:list}}/>)
  fireEvent.click(screen.getByRole('button',{name:'Find in list'}))
  const search=screen.getByRole('searchbox')
  fireEvent.change(search,{target:{value:'#1'}})
  fireEvent.keyDown(search,{key:'Enter'})
  await waitFor(()=>expect(scroll).toHaveBeenCalledTimes(2))
})

it('does not rescan unchanged data during playback and refreshes after edits',()=>{
  const fields=vi.fn(source.fields)
  const list={current:null}
  const {rerender}=render(<RowFinder source={{...source,fields,data:rows}} list={list}/>)
  fireEvent.click(screen.getByRole('button',{name:'Find in list'}))
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'door'}})
  fields.mockClear()
  rerender(<RowFinder source={{...source,fields,data:rows}} list={list}/>)
  expect(fields).not.toHaveBeenCalled()
  rerender(<RowFinder source={{...source,fields,data:[...rows]}} list={list}/>)
  expect(fields).toHaveBeenCalled()
})
