import {expect,it} from 'vitest'
import {carryProjectMatches,castEvidence,identifyFaces,samples} from '../cast-evidence'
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

import {identifyVoices,voiceProposals} from '../voice-identification'

it('derives voice and face hints from a saved scan without enrolling or overwriting anyone',()=>{
  const spans=Array.from({length:7},(_,i)=>[2*i,2*i+1])
  const job={...report.job,spans}
  const lines=spans.map(([start,end],i)=>({start,end,text:'Distinct phrase '+i,speaker:i<5?'Guide':'',speaker_confidence:.9}))
  const voices=lines.map(s=>({...s,group:0}))
  const faces=[10,12].flatMap(start=>[0,.1,.2,.3,.4].map((t,i)=>({group:0,at:start+t,mouth:i%2?.3:.1})))
  const index=indexReport({schema:1,seconds:14,job,voiceEnabled:true,voices,faces})
  const scan={index,job,labels:{},audio:true}
  const groups=['V0','F0'].map(id=>[id,index.appearances.filter(a=>a.id===id)] as [string,typeof index.appearances])
  const derive=(s:typeof lines)=>identifyVoices(castEvidence(scan,groups,s,[]),scan,s,[])
  const items=derive(lines)
  expect(items[0]).toMatchObject({automatic:true,suggestion:'Guide',linked:false})
  expect(items[1]).toMatchObject({suggestion:'Guide',linked:false})
  const proposals=voiceProposals(scan,items,lines)
  expect(proposals[0].review).toBe(false)
  expect(proposals[5]).toMatchObject({name:'Guide',confidence:'review',review:true})
  expect(scan.labels).toEqual({})
  expect(lines[5].speaker).toBe('')
  expect(derive(lines.map(l=>({...l,text:'Repeat'})))[0].automatic).toBeFalsy()
  expect(derive(lines.map((l,i)=>i===5?{...l,speaker:'Pilot',speaker_manual:true}:l))[0].automatic).toBeFalsy()
  const scripted={...scan,script:new Map(lines.slice(0,5).map(l=>[l.text.toLowerCase(),'Guide']))}
  const blank=lines.map(l=>({...l,speaker:'',speaker_confidence:0}))
  const base=castEvidence(scripted,groups,blank,[])
  expect(identifyVoices(base,scripted,blank,[])[0].automatic).toBe(true)
  expect(identifyVoices(base,scripted,blank,[],['Guide'])[0].automatic).toBeFalsy()
  expect(identifyVoices(base,{...scripted,labels:{V0:'Pilot'}},blank,[])[0].automatic).toBeFalsy()
  index.lines[0].voices.add('V1')
  expect(derive(lines)[0].automatic).toBeFalsy()
})

it('keeps face positions paired with the first detection in each appearance',()=>{
  const scan:Report={...report,voices:[],faces:[{at:1,group:0},{at:1.2,group:0,box:[0,0,.1,.1]},{at:4,group:0,box:[.5,.5,.2,.3]}]}
  const hits=indexReport(validate(scan,job)).appearances
  expect(hits[0].box).toBeUndefined()
  expect(hits[1].box).toEqual([.5,.5,.2,.3])
  expect(()=>validate({...scan,faces:[{at:1,group:0,box:[.8,0,.4,.2]}]},job)).toThrow()
})

import { positioned } from '../face-positions'
import {clipKey,splitSamples,appearanceKey,splitFaces,visibleReport,type Decision} from '../recognition'
it('excludes a single appearance or clip from dialogue and presence while preserving the original report',()=>{
  const scan:Report={...report,
    voices:[{group:0,start:0,end:1},{group:0,start:2,end:3}],
    faces:[0,2].flatMap(start=>[0,.1,.2,.3,.4].map((t,i)=>({group:0,at:start+t,mouth:i%2?.3:.1}))),
    portraits:[{group:0,at:.2,jpeg:'/9j/AAAA'}],
    references:[{id,kind:'voice',group:0},{id,kind:'face',group:0}]}
  const edits:Decision[]=[{action:'omit',name:'',id:'F0',at:1,sample:[0,.4]},
    {action:'omit',name:'',id:'V0',at:2,sample:[2,3]}]
  const trimmed=visibleReport(scan,edits)
  const index=indexReport(trimmed)
  expect(index.lines[0].moving).toEqual([])
  expect(index.lines[0].voices.has('V0')).toBe(true)
  expect(index.lines[1].moving).toEqual(['F0'])
  expect(index.lines[1].voices.size).toBe(0)
  expect(trimmed.portraits).toEqual([])
  expect(trimmed.references).toEqual([])
  expect(trimmed.related).toEqual([])
  expect(trimmed.matches).toEqual([])
  expect(visibleReport(scan,[{id:'F0',name:'',action:'ignore',at:3}]).faces).toEqual([])
  expect(visibleReport(scan,[])).toBe(scan)
  expect(scan.faces).toHaveLength(10)
  expect(scan.voices).toHaveLength(2)
})

it('separates just one appearance, including motion, portrait and recovered positions across reloads',()=>{
  const scan:Report={...report,faces:[{group:0,at:6},{group:0,at:1},{group:1,at:2},
    ...[2,2.1,2.2,2.3,2.4].map((at,i)=>({group:0,at,mouth:i%2?.2:0}))],
    portraits:[{group:0,at:2.1,jpeg:'test'}],references:[{kind:'face',group:0,id}]}
  const key=appearanceKey(scan,'F0',2)!
  const separated=splitFaces(scan,{F0:'Guide',[key]:''})
  expect(separated.faces.map(f=>'F'+f.group)).toEqual(['F0','F0','F1',key,key,key,key,key])
  expect(separated.references).toEqual([])
  expect(separated.matches).toEqual([])
  expect(separated.voices).toBe(scan.voices)
  expect('F'+separated.portraits![0].group).toBe(key)
  const restored=splitFaces(structuredClone(scan),{F0:'Guide',[key]:'Reader'})
  const indexed=indexReport(restored)
  expect(indexed.lines[1].moving).toEqual([key])
  const box:[number,number,number,number]=[.2,.2,.1,.1]
  const rows=positioned(indexed.appearances,scan,{analysis:'test',boxes:[{index:3,box}]})
  expect(rows.find(r=>r.id===key)).toMatchObject({start:2,end:2.4,box})
  expect(rows.find(r=>r.id==='F1')?.box).toBeUndefined()
  expect(rows.filter(r=>r.id==='F0').map(r=>r.start)).toEqual([1,6])
  expect(visibleReport(restored,[{id:'F0',action:'ignore',name:'',at:3}]).faces.some(f=>'F'+f.group===key)).toBe(true)
  expect(scan.faces[3].group).toBe(0)
  expect(splitFaces(scan,{F0:'Guide'})).toBe(scan)
})

it('separates the selected voice turn across sorting, ignores, reload and undo',()=>{
  const scan:Report={...report,voices:[{group:0,start:2,end:3},{group:0,start:0,end:1},{group:0,start:2,end:2.4}],
    references:[{kind:'voice',group:0,id}]}
  const index=indexReport(scan)
  const row=index.appearances.find(a=>a.speaking&&a.end===3)!
  const key=clipKey(scan,row.clip!)!
  const labels={V0:'Guide',[key]:'Reader'}
  const split=splitSamples(structuredClone(scan),labels)
  expect(split.voices.map(v=>'V'+v.group)).toEqual([key,'V0','V0'])
  expect(split.references).toEqual([])
  expect(split.faces).toEqual(scan.faces)
  expect([...indexReport(split).lines[0].voices]).toEqual(['V0'])
  const trimmed=visibleReport(split,[{id:'V0',name:'',action:'ignore',at:1}])
  expect([...indexReport(trimmed).lines[1].voices]).toEqual([key])
  expect(splitSamples(scan,{V0:'Guide',[key]:''}).voices[0].group).toBe(split.voices[0].group)
  expect(splitSamples(scan,{V0:'Guide'})).toBe(scan)
})

it('borrows a confirmed face only across strong, separate detections with shared context',()=>{
  function scan(at=3,score=.99,labels:Record<string,string>={F0:'Guide'}){
    const index=indexReport({...report,voices:[],matches:[],faces:[1,at,5].map((at,group)=>({group,at})),
      related:[{kind:'face',group:0,other:1,score},{kind:'face',group:1,other:2,score}]})
    const state={...lab,index,labels}
    const items=castEvidence(state,index.appearances.map(r=>[r.id,[r]]),[],[])
    return identifyFaces(items,state,[],[],[{start:0,end:6}])
  }
  expect(scan()[1]).toMatchObject({name:'Guide',automatic:true,linked:false})
  expect(scan()[2].automatic).toBeUndefined()
  expect(scan(1)[1].automatic).toBeUndefined()
  expect(scan(3,.95)[1].automatic).toBeUndefined()
  expect(scan(3,.99,{}).some(c=>c.automatic)).toBe(false)
  expect(scan(3,.99,{F0:'Guide',F1:''})[1].automatic).toBeUndefined()
  expect(scan(7).some(c=>c.automatic)).toBe(false)
})

it('carries exact confirmed project identities without copying prior group numbers or overriding exclusions',()=>{
  const refs=[{kind:'voice' as const,group:1,id},{kind:'face' as const,group:0,id}]
  const links=refs.map(r=>({...r,name:'Guide'}))
  const state={...lab,index:indexReport({...report,references:refs})}
  const items=castEvidence(state,groups,[],links)
  const carry=carryProjectMatches(items,state,links,[],[])
  expect(carry.filter(c=>c.carried).map(c=>c.id)).toEqual(['F0','V1'])
  expect(state.labels).toEqual({})
  expect(carryProjectMatches(items,state,links,[],['guide']).some(c=>c.carried)).toBe(false)
  const overridden={...state,labels:{V1:''}}
  expect(carryProjectMatches(items,overridden,links,[{id:'F0',name:'Guide',action:'reject',at:1}],[]).some(c=>c.carried)).toBe(false)
  expect(carryProjectMatches(items,state,[],[],[]).some(c=>c.carried)).toBe(false)
})
