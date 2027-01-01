import { expect, it } from 'vitest'
import { flagRepeats, flagsForMusic, flagsForAdr, flagsForVfx, handoff, reviewRows, type Entry } from '../turnover'
import { sheet } from '../workspace-tools'

const entry: Entry = { id:'1', title:'C-12', start:'01:00:00:00', group:'Blue', status:'Review', flags:['Awaiting review'], detail:'Sky replacement' }
const rows = [entry, {...entry, id:'2', start:'02:00:00:00', group:'Red', flags:[]}]

it('keeps every placement and matches words across columns without rewriting the source',()=>{
  expect(reviewRows(rows,'SKY c-12','','')).toEqual(rows)
  expect(reviewRows(rows,'02:00','Red','')).toEqual([rows[1]])
  expect(reviewRows(rows,'','Red','*')).toEqual([])
  expect(reviewRows(rows,'','','Awaiting review')).toEqual([entry])
})
it('does not imply a missing master for historical music metadata',()=>{
  expect(flagsForMusic('Cleared',undefined)).toEqual([])
  expect(flagsForMusic('Original score',false)).toEqual(['No master attached'])
  expect(flagsForMusic('Pending',true)).toEqual(['Check rights'])
})
it('distinguishes ADR placement from recording and excludes omissions',()=>{
  expect(flagsForAdr('omit','','moved')).toEqual([])
  expect(flagsForAdr('approved','A','moved')).toEqual(['Verify placement'])
  expect(flagsForAdr('recorded','')).toEqual(['Review recording','No actor'])
})
it('leaves approved, final and omitted VFX alone',()=>{
  for(const status of ['Approved','Final','Omitted']) expect(flagsForVfx(status,'')).toEqual([])
  expect(flagsForVfx('Changes',' ')).toEqual(['Changes requested','No vendor'])
})
it('marks both repeated credits only within a section',()=>{
  const result=flagRepeats([...rows,{...entry,id:'3',title:' c-12 '}])
  expect(result.map(r=>r.flags.includes('Repeated credit'))).toEqual([true,false,true])
  expect(entry.flags).toHaveLength(1)
})
it('keeps counts private, preserves timecodes and sanitizes exported values',()=>{
  const data=handoff('VFX','Cut 4','Vendor',[...rows,{...entry,id:'3',detail:'=bad()'}])
  expect(data.tasks[1].detail).toContain('02:00:00:00')
  expect(data.summary).toContain('3 items · 2 to check')
  expect(data.summary).not.toContain(entry.detail)
  expect(sheet(data.sheet)).toContain("'=bad()")
})
