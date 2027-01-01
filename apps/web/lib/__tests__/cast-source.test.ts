import {expect,it} from 'vitest'
import {sourceHints,sourceRanges} from '../cast-source'
import {auditStats,recognitionQueue,reviewed,type Decision} from '../recognition'
import {castEvidence} from '../cast-evidence'
import {indexReport} from '../character-lab'
const picture={fps:24,start_frame:0,cut_points:[0,48,96],cut_clips:['Take A','Take B'],cut_src:[[100,24],[100,24]] as [number,number][]}
const clock={fps:24,startFrames:0}
const face={id:'F1',start:.5,end:1,speaking:false}
const ref='a'.repeat(32)
const links=[{id:ref,kind:'face' as const,name:'Pilot'}]
const anchor={ref,clip:'Take A',rate:24,first:114,last:130}
it('matches shifted record positions by overlapping AAF source frames and clip, never by voice',()=>{
  const ranges=sourceRanges([['F1',[face]],['V1',[{...face,id:'V1',speaking:true}]]],picture,clock)
  expect(ranges.size).toBe(1)
  expect(sourceHints(ranges,[anchor],links).get('F1')).toEqual(new Set(['Pilot']))
  for(const a of [{...anchor,rate:25},{...anchor,first:130},{...anchor,clip:'Take B'}])
    expect(sourceHints(ranges,[a],links).size).toBe(0)
  expect(sourceHints(ranges,[anchor],[]).size).toBe(0)
  expect(sourceRanges([['F1',[face]],['F2',[{...face,id:'F2'}]]],picture,clock).size).toBe(0)
})
it('keeps blind scores separate from suggestions, linked names and pending decisions',()=>{
  const job={asset:'a',version:'v',project:'p',spans:[]}
  const index=indexReport({job,schema:1,seconds:3,faces:[],voices:[],voiceEnabled:false})
  const rows=castEvidence({job,index,labels:{},audio:false},[['F1',[face]]],[],links,[],new Map([['F1',new Set(['Pilot'])]]))
  const trial:Decision={action:'audit',id:'F1',name:'Pilot',answer:'Officer',at:1}
  expect(auditStats([trial],false)).toBe('0 of 1 correct')
  expect(auditStats([trial],true)).toBe('No checks yet')
  expect(recognitionQueue(reviewed(rows,[trial]),[trial])[0]).toMatchObject({suggestion:'Pilot',linked:false})
})
