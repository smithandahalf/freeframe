// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest'
import {POST} from '@/app/api/character-scan/route'
import {compareDecisions,exactPairs,type Saved,type Pair} from '../cast-carry'
import {appearanceKey,clipKey,splitSamples,visibleReport} from '../recognition'

function cut(version:string,shift:number,group:number):Saved{
  return {labels:{},history:[],report:{job:{project:'film',asset:'cut',version,spans:[]},schema:1,seconds:30,
    voiceEnabled:true,faces:[1,1.25,5].map(at=>({group,at:at+shift})),
    voices:[1,5].map(start=>({start:start+shift,end:start+1+shift,group}))}}
}
const pairs:Pair[]=[0,1,2].map(i=>({kind:'face' as const,priorIndex:i,currentIndex:i}))
for(const i of [0,1])pairs.push({kind:'voice',priorIndex:i,currentIndex:i})

it.each([true,false])('reconstructs old split labels and omitted samples, either direction (%s)',reverse=>{
  const older=cut('a',0,9),newer=cut('b',10,2)
  const [from,to]=reverse?[newer,older]:[older,newer]
  const {voices,faces}=from.report
  const face='F'+faces[0].group,voice='V'+voices[0].group
  from.labels[appearanceKey(from.report,face,faces[0].at)!]='Guide'
  from.labels[clipKey(from.report,voices[0])!]='Pilot'
  from.history=[{id:face,action:'omit',sample:[faces[2].at,faces[2].at],name:'',at:1},
    {id:voice,action:'omit',sample:[voices[1].start,voices[1].end],name:'',at:2}]
  const original=JSON.stringify([from,to])
  const result=compareDecisions(from,to,pairs)
  expect(result.choices.map(r=>r.name).sort()).toEqual(['Guide','Pilot',null,null])
  const labels=Object.fromEntries(result.choices.filter(r=>r.name).map(r=>[r.key,r.name!]))
  const filtered=visibleReport(splitSamples(to.report,labels),result.choices.filter(r=>!r.name).map(r=>({
    action:'omit',id:r.id,name:'',at:1,sample:[r.start,r.end]
  })))
  expect(filtered.faces).toHaveLength(2)
  expect(filtered.voices).toHaveLength(1)
  expect(labels['V'+filtered.voices[0].group]).toBe('Pilot')
  expect(labels['F'+filtered.faces[1].group]).toBe('Guide')
  expect(JSON.stringify([from,to])).toBe(original)
})

it('withholds partial, duplicate, excluded and manually corrected matches',()=>{
  const a=cut('a',0,0),b=cut('b',10,1)
  a.labels={F0:'Guide',V0:'Pilot'}
  b.labels[clipKey(b.report,b.report.voices[0])!]='Crew'
  const result=compareDecisions(a,b,pairs.slice(1))
  expect(result.choices.map(r=>r.start)).toEqual([15,15])
  expect(result.protectedCount).toBe(1)
  expect(compareDecisions(a,b,[...pairs,...pairs]).choices).toHaveLength(0)
  expect(compareDecisions(a,b,pairs,['Guide','Pilot']).choices).toHaveLength(0)
  expect(()=>compareDecisions(a,a,pairs)).toThrow()
})

it('matches the sound independently of changed picture, rejects repeated source coordinates',()=>{
  const data=(at:number)=>({asset:'cut',version:'version',analysis:'x',faces:[],voices:[[at,at+1] as [number,number]],
    spans:[{kind:'sound' as const,source:'abc',startUs:at*1e6,endUs:(at+2)*1e6,sourceStartUs:0,sync:'verified' as const}]})
  const a=data(2),b=data(9)
  expect(exactPairs(a,b)).toEqual([{kind:'voice',priorIndex:0,currentIndex:0}])
  b.voices.push([9,10])
  expect(exactPairs(a,b)).toEqual([])
})

afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})
it('does not let an older scan worker claim a comparison',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  vi.stubGlobal('fetch',async()=>new Response(null,{status:200}))
  const relay=(action:string,supported=false)=>POST(new Request('https://preview.invalid/api/character-scan',{
    method:'POST',headers:{'x-action':action,'x-channel':'a'.repeat(64),'x-scan':'b'.repeat(64),
      authorization:'Bearer test','content-length':'40','x-character-carryover':supported?'1':'0'},body:new Uint8Array(40)
  }))
  expect((await relay('carryover-start')).status).toBe(201)
  expect((await relay('claim')).status).toBe(204)
  expect((await relay('claim',true)).headers.get('x-action')).toBe('carryover-start')
  await relay('clear')
})
