import {expect,it} from 'vitest'
import {musicOverlaps} from '../music-voices'
import type {Candidate} from '@/lib/cast-evidence'

const clip={id:'V1',start:5,end:6,speaking:true}
const voice:Candidate={id:'V1',rows:[clip],voice:true,linked:false,manual:false,name:'',suggestion:'',
  rank:0,reason:'Unidentified',ref:undefined,photo:undefined}
const spans=[{start:4,end:7},{start:10,end:12}]
it('uses individual music edits and protects existing names and split clips',()=>{
  for(const c of [{...voice,linked:true},{...voice,automatic:true},{...voice,carried:true},
    {...voice,voice:false},{...voice,rows:[{...clip,sourceGroup:0}]},
    {...voice,rows:[{...clip,start:7,end:10}]}]){
    expect(musicOverlaps([c],[],spans)).toEqual([])
  }
})
it('keeps dialogue, partial overlaps and possible names out of the one-click selection',()=>{
  expect(musicOverlaps([voice],[],spans)[0].warning).toBe('')
  expect(musicOverlaps([voice],[{start:5.5,end:7,speaker:'M',text:'Hello'}],spans)[0].warning).toContain('Dialogue')
  expect(musicOverlaps([{...voice,suggestion:'M'}],[],spans)[0].warning).toContain('Possible')
  expect(musicOverlaps([voice],[],[{start:5.5,end:7}])[0].warning).toContain('Partial')
})
