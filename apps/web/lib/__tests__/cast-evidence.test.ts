import {expect,it} from 'vitest'
import {castEvidence,samples} from '../cast-evidence'
import {indexReport,validate,type Report} from '../character-lab'

const id='c'.repeat(32)
const job={project:'test',asset:'a',version:'v',spans:[[0,1],[2,3]]}
const segments=job.spans.map(([start,end])=>({start,end,text:'Sample',speaker:'Guide',speaker_confidence:.9}))
const report:Report={schema:1,job,seconds:12,voiceEnabled:true,faces:[{group:0,at:1}],
  voices:[{group:0,start:0,end:3},{group:1,start:4,end:5}],
  matches:[{kind:'face',group:0,reference:id,score:.95}],
  related:[{kind:'voice',group:1,other:0,score:.87}]}
const index=indexReport(report)
const lab={job,index,labels:{},audio:true}
const groups=index.appearances.map(a=>[a.id,[a]] as [string,typeof index.appearances])
it('keeps transcript guesses separate from linked names and requires a matching project reference and kind',()=>{
  const items=castEvidence(lab,groups,segments,[{id,kind:'voice',name:'Reader'}])
  expect(items.map(c=>c.name)).toEqual(['Guide','',''])
  expect(items.every(c=>!c.linked)).toBe(true)
  const next=castEvidence({...lab,labels:{V0:'Guide'}},groups,segments,[{id,kind:'face',name:'Reader'}])
  expect(next.map(c=>c.name)).toEqual(['Guide','Reader','Guide'])
  expect(next.map(c=>c.linked)).toEqual([true,false,false])
})
it('holds conflicting identities for review and preserves explicit choices',()=>{
  const linked={...lab,labels:{V1:'Reader'}}
  expect(castEvidence(linked,groups,segments,[])[0]).toMatchObject({name:'',reason:expect.stringContaining('Conflicting')})
  expect(castEvidence({...lab,labels:{V0:'Other'}},groups,segments,[])[0].name).toBe('Other')
})
it('accepts older reports and rejects external portraits or invalid IDs',()=>{
  expect(validate({...report,matches:undefined,related:undefined},job)).toBeTruthy()
  expect(()=>validate({...report,portraits:[{group:0,at:1,jpeg:'https://invalid'}]},job)).toThrow()
  expect(()=>validate({...report,references:[{group:0,kind:'face',id:'bad'}]},job)).toThrow()
})
it('auditions distinct samples across the cut, favoring longer clips',()=>{
  const rows=[0,2,4,6,8,10].map(start=>({id:'V0',start,end:start+(start?1.5:.1),speaking:true}))
  expect(samples(rows).map(r=>r.start)).toEqual([2,6,10])
  expect(samples(rows.slice(0,1))).toHaveLength(1)
})

it('withholds identity guesses for mixed voices when the scanner omits a reference',()=>{
  const restricted=indexReport({...report,references:[]})
  expect(castEvidence({...lab,index:restricted},groups,segments,[])[0]).toMatchObject({manual:true,name:''})
})

it('reuses saved motion and speech across scenes, including cut-only samples, without changing names',()=>{
  const faces=[0,2].flatMap(start=>[0,.1,.2,.3,.4].map((t,i)=>({at:start+t,group:0,mouth:i%2?.3:.1})))
  const saved=indexReport({...report,faces,references:[],matches:[],related:[]})
  const scenes=job.spans.map(([start,end])=>({start,end,characters:['Guide']}))
  const lines=segments.map(s=>({...s,speaker_confidence:.6}))
  const labels={}
  const data=castEvidence({...lab,index:saved,labels},groups,lines,[],scenes)
  expect(data[0]).toMatchObject({suggestion:'Guide',manual:true,linked:false,name:''})
  expect(data[1]).toMatchObject({suggestion:'Guide',manual:true,linked:false,name:''})
  expect(data[1].reason).toContain('Mouth movement during 2 lines across 2 scenes')
  expect(labels).toEqual({})
  const clear=lines.map(s=>({...s,speaker_manual:true,speaker:undefined}))
  expect(castEvidence({...lab,index:saved},groups,clear,[],scenes).every(c=>!c.suggestion)).toBe(true)
})
it('uses uncontested confirmed dialogue, never a silent face or competing confirmed names',()=>{
  const manual=segments.map(s=>({...s,speaker_manual:true,speaker_confidence:undefined}))
  const split=[manual[0],{...manual[1],speaker:'Reader'}]
  expect(castEvidence(lab,groups,split,[])[0].suggestion).toBe('')
  const single=castEvidence(lab,groups,[manual[0],{...manual[1],speaker:undefined}],[])
  expect(single[0].suggestion).toBe('Guide')
  expect(single[1].suggestion).toBe('')
})
it('adds suggestions from confirmed faces without chaining or replacing links',()=>{
  const faces=[0,1,2].map(group=>({group,at:group*2}))
  const saved=indexReport({...report,voices:[],faces,matches:[],related:[
    {kind:'face',group:1,other:0,score:.98},{kind:'face',group:2,other:1,score:.98}]})
  const all=saved.appearances.map(a=>[a.id,[a]] as [string,typeof saved.appearances])
  const result=castEvidence({...lab,index:saved,labels:{F0:'Reader'}},all,segments,[])
  expect(result.map(c=>c.suggestion)).toEqual(['','Reader',''])
  expect(result[0].linked).toBe(true)
})

it('realigns the same cut by media time after a failed or changed transcript without reusing old line indexes',()=>{
  const saved=indexReport(report)
  expect(saved.align([])).toEqual([])
  const retimed=saved.align([[4,5],[7,8]])
  expect([...retimed[0].voices]).toEqual(['V1'])
  expect([...retimed[1].voices]).toEqual([])
  expect([...saved.lines[0].voices]).toEqual(['V0'])
  expect(saved.appearances.some(a=>a.id==='F0')).toBe(true)
})
