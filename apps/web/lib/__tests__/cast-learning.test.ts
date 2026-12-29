// @vitest-environment node
import {it,expect,vi,afterEach} from 'vitest'
import {groupEvidence,makePlan,readMatches,refreshMatches,learnedCandidates} from '../cast-learning'
import {sampleKeyAt} from '../recognition'
import {pair} from '../character-scan'
import type {Report} from '../character-lab'
import type {Candidate} from '../cast-evidence'
import {POST} from '@/app/api/character-scan/route'

vi.mock('../auth',()=>({getAccessToken:()=> 'mock'}))
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})
const face={kind:'face' as const,group:0,id:'a'.repeat(32)}
const voice={kind:'voice' as const,group:1,id:'b'.repeat(32)}
const target={...face,group:2,id:'c'.repeat(32)}
const report:Report={schema:1,job:{project:'film',asset:'edit',version:'v',spans:[]},seconds:10,
  voiceEnabled:true,references:[face,voice,target],faces:[{group:0,at:1},{group:0,at:1.2},{group:0,at:4},{group:2,at:7}],
  voices:[{group:1,start:1,end:2},{group:1,start:4,end:5}]}
const planFor=(...args:Parameters<typeof groupEvidence>)=>makePlan('film',[],groupEvidence(...args),[],[])
const faceOne=sampleKeyAt(report,false,0)!,faceTwo=sampleKeyAt(report,false,2)!
const voiceOne=sampleKeyAt(report,true,0)!,voiceTwo=sampleKeyAt(report,true,1)!
it('uses complete individual decisions from earlier cuts, with temporary profiles and no names in the request',async()=>{
  const old=groupEvidence(report,{[faceOne]:'Guide',[faceTwo]:'Guide',[voiceOne]:'Pilot',[voiceTwo]:'Pilot'},[])
  const plan=await makePlan('film',old,[old[2]],[],[])
  expect(plan.request.unanimous.map(r=>r.id)).toEqual([face.id,voice.id])
  expect(plan.request.targets).toEqual([target])
  expect(plan.request.confirmed).toEqual([])
  expect(JSON.stringify(plan.request)).not.toMatch(/Pilot|Guide|https:/)
  expect(plan.request.unanimous[0].profile).toMatch(/^[a-f0-9]{64}$/)
})

it('withholds partial, conflicting, unlinked, ignored and mixed examples, including previous group links',async()=>{
  const a=await planFor(report,{[faceOne]:'Guide',[voiceOne]:'Pilot',[voiceTwo]:'Other'},[])
  expect(a.examples.size).toBe(0)
  expect(a.request.targets).toEqual([target])
  const fixed=groupEvidence(report,{F0:'Guide',V1:'Pilot',[voiceOne]:''},[{id:'F0',action:'omit',name:'',sample:[1,1.2],at:1}])
  expect((await makePlan('film',[],fixed,[{...face,name:'Guide'},{...voice,name:'Pilot'}],[])).examples.size).toBe(0)
  expect((await planFor(report,{F0:'Guide'},[{id:'F0',action:'mixed',name:'',at:2}])).examples.size).toBe(0)
})

it('never revives paused, forgotten or excluded references and drops examples after undo',async()=>{
  const old=groupEvidence(report,{F0:'Guide',V1:'Pilot'},[])
  const plan=await makePlan('film',[],old,[{...face,name:'Guide',paused:true},{...voice,name:''}],[])
  expect(plan.examples.size).toBe(0)
  expect((await makePlan('film',[],old,[],['guide','Pilot'])).examples.size).toBe(0)
  expect((await planFor(report,{},[])).examples.size).toBe(0)
})

it('blocks a rejected name even when the helper returns it, and rejects stale responses',async()=>{
  const plan=await planFor(report,{F0:'Guide'},[{id:'F2',action:'reject',name:'guide',at:1}])
  expect(plan.request.rejected[0].profile).toBe(plan.request.unanimous[0].profile)
  const result={schema:1,analysis:plan.request.analysis,matches:[{...target,reference:face.id,score:.99}],unavailable:[],unavailableExamples:[]}
  expect(readMatches(plan,result).matches.size).toBe(0)
  expect(()=>readMatches(plan,{...result,analysis:'stale'})).toThrow()
})

it('keeps strong names provisional, excludes simultaneous sightings and never writes a label',()=>{
  const labels={F0:'Guide'}
  const candidate=(id:string,at:number)=>({id,ref:face,reason:'',suggestion:'',rows:[{start:at,end:at+.2}]}) as Candidate
  const items=[{...candidate('F0',1),name:'Guide',linked:true},candidate('F2',1),candidate('F3',4),candidate('F4',6)]
  const learned=new Map(items.map(c=>[c.id,{name:'Guide',score:c.id==='F4'?.95:.99}]))
  const results=learnedCandidates(items,learned,labels)
  expect(results[0]).toBe(items[0])
  expect(results[1]).toBe(items[1])
  expect(results[2]).toMatchObject({carried:true,automatic:true,name:'Guide'})
  expect(results[3]).toMatchObject({automatic:false,suggestion:'Guide'})
  expect(labels).toEqual({F0:'Guide'})
})

it('refreshes through a capability gated encrypted relay without requesting a scan or media',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const connection=await pair('A'.repeat(43)+'=')
  const plan=await planFor(report,{F0:'Guide'},[])
  const actions:string[]=[]
  const encode=(value:string)=>new TextEncoder().encode(value)
  vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
    if(!url.startsWith('/workspace-preview/')){
      expect(url.endsWith('/auth/me')).toBe(true)
      return new Response(null)
    }
    const headers=new Headers(init.headers)
    const action=headers.get('x-action')!
    actions.push(action)
    if(init.body instanceof Blob)headers.set('content-length',String(init.body.size))
    const res=await POST(new Request('https://preview.invalid'+url,{...init,headers}))
    if(action!=='refresh-start')return res
    const id=headers.get('x-scan')!
    const worker=(action:string,supported:boolean,body?:Blob)=>POST(new Request('https://preview.invalid/',{
      method:'POST',body,headers:{'x-channel':connection.channel,'x-scan':id,'x-action':action,'x-character-library':'3',
        'x-character-refresh':supported?'1':'0','content-length':String(body?.size??0)}}))
    expect((await worker('claim',false)).status).toBe(204)
    const claim=await worker('claim',true)
    expect(claim.headers.get('x-action')).toBe('refresh-start')
    const packet=new Uint8Array(await claim.arrayBuffer())
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.slice(0,12),additionalData:encode('request:'+id)},connection.key,packet.slice(12))
    expect(JSON.parse(new TextDecoder().decode(plain))).toEqual({refresh:plan.request})
    const iv=crypto.getRandomValues(new Uint8Array(12))
    const result=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode('result:'+id)},connection.key,
      encode(JSON.stringify({schema:1,analysis:plan.request.analysis,revision:'d'.repeat(32),matches:[
        {kind:'face',group:2,reference:face.id,score:.99}],unavailable:[{kind:'voice',group:1}],unavailableExamples:[]})))
    expect((await worker('complete',true,new Blob([iv,result]))).status).toBe(204)
    return res
  })
  const result=await refreshMatches(connection,plan,new AbortController().signal)
  expect(result.matches.get('F2')?.name).toBe('Guide')
  expect(result.unavailable).toBe(1)
  expect(actions).toEqual(['refresh-start','poll','clear'])
})

it('keeps a single split decision local even when it covers every detection in its group',async()=>{
  const only=sampleKeyAt(report,false,3)!
  const state=groupEvidence(report,{[only]:'Guide'},[])
  const plan=await makePlan('film',[],state,[],[])
  expect(plan.request.unanimous).toEqual([])
  expect(plan.request.targets).not.toContainEqual(target)
  expect((await makePlan('film',[],state,[{...target,name:'Guide'}],[])).request.confirmed).toHaveLength(1)
})
