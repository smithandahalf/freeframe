import { it, expect } from 'vitest'
import { commands, toolDestination, changesForReview, empty, revise, sheet, sceneStats, snapPercent } from '../workspace-tools'
import type { CutInfo } from '../edit-history'

it('keeps commands in the current project and omits asset commands outside a cut',()=>{
  expect(commands('p','/workspace-preview/projects/p/assets/cut/vfx','>cue music')).toEqual([['Music cue sheet','/projects/p/assets/cut/cue-sheet']])
  expect(commands('p','/projects/q/assets/cut','>vfx')).toEqual([])
})
it('keeps repeated shots, frame zero, uncertain pairs and removals',()=>{
  const rows=changesForReview({since:{} as CutInfo,per_use:true,unchanged:1,items:{
    'fx@a@16':{kind:'shorter',from:0,delta:-4},'fx@a@0':{kind:'same',unsure:true,delta:0}
  },hand:['fx@a@16'],removed:[{name:'old',frames:3,record_in:2}]})
  expect(rows.map(r=>[r.name,r.at,r.previous,r.pairing,r.delta])).toEqual([
    ['fx@a',0,null,'Check',0],['fx@a',16,0,'Manual',-4],['old',null,2,'Removed',-3]])
})
it('neutralizes pasted formulas without changing numeric frame deltas',()=>{
  expect(sheet([[' =1','hi\nthere','@name',-8,null]])).toBe("' =1\thi there\t'@name\t-8\t")
})
it('supports bounded branching session undo without mutating previous tasks',()=>{
  const first=revise(empty,[{source:'SFX',title:'door',detail:'close'}])
  const second=revise(first,[{...first.now[0],done:true}])
  expect(revise(second,'undo').now).toEqual(first.now)
  expect(revise(revise(second,'undo'),'redo').now).toEqual(second.now)
  expect(revise(revise(second,'undo'),[]).future).toEqual([])
})
it('tracks blocks through page boundaries and isolates consecutive headings',()=>{
  expect([...sceneStats(['action','scene','scene','dialogue','action'].map(type=>({type})),[1,1,1,2,3])]).toEqual([
    [1,{end:1,lines:0,action:0}],[2,{end:3,lines:1,action:1}]])
})
it('snaps each axis by display pixels and supports a modifier bypass',()=>{
  expect(snapPercent(50.6,500,false)).toBe(50)
  expect(snapPercent(50.6,1000,false)).toBe(50.6)
  expect(snapPercent(50.6,500,true)).toBe(50.6)
})

it('routes aliases to cut tools and keeps the selected transcript version',()=>{
  const find=(q:string)=>commands('p','/projects/p/assets/a/vfx',q)[0][1]
  expect(toolDestination(find('>faces'),'v 2')).toBe('/projects/p/assets/a/transcript?view=characters&version=v%202')
  expect(toolDestination(find('>screenplay transcript'),'v')).toBe('/projects/p/assets/a/transcript?view=screenplay&version=v')
  expect(find('>cut list')).toBe('/projects/p/assets/a/sync')
  expect(find('>gang')).toBe('/projects/p/assets/a/changes')
  expect(find('>sfx')).toBe('/sfx')
})
