// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest'
import {POST} from '@/app/api/character-scan/route'
import {fetchPass,requestPass} from '../face-positions'
import {finishLooks,lookIndex,lookRequest,lookSamples,wardrobeMatcher,type LookState} from '../wardrobe'
import {pair} from '../character-scan'
import {indexReport,type Report,type FaceBox} from '../character-lab'
import {appearanceKey,splitSamples,visibleReport} from '../recognition'
import {type ReviewFace} from '../face-review'

vi.mock('../auth',()=>({getAccessToken:()=> 'mock'}))
vi.mock('../api',()=>({api:{get:vi.fn()}}))
afterEach(()=>{vi.unstubAllGlobals()})
const job={asset:'11111111-1111-1111-1111-111111111111',project:'33333333-3333-3333-3333-333333333333',
  version:'22222222-2222-2222-2222-222222222222',spans:[[0,1]]}
const box:FaceBox=[.2,.2,.1,.1]
const report:Report={schema:1,job,seconds:12,voiceEnabled:true,voices:[{start:0,end:1,group:7}],
  faces:[{group:1,at:2,box},{group:0,at:2,box:[.65,.3,.2,.2]},{group:1,at:4,box},{group:0,at:8}]}
const outfit=Array.from({length:56},(_,i)=>i===1?1:0)
const hair=Array.from({length:16},(_,i)=>i===0?1:0)
const sample={index:2,outfit,hair}
const ticket={channel:'channel',started:0,id:'job'}
const pending:LookState={revision:'a',looks:[{index:0,outfit}],pending:{ticket,analysis:'tag',indices:[2]}}
const valid={schema:1,...job,analysis:'tag',looks:[sample]}

it('uses original indices after corrections and omissions and leaves the input unchanged',()=>{
  const before=structuredClone(report)
  const labels={V7:'Captain',[appearanceKey(report,'F1',4)!]:'Pilot'}
  const visible=visibleReport(splitSamples(report,labels),[{id:'F1',action:'omit',name:'',sample:[2,2],at:0}])
  const rows=indexReport(visible).appearances
  expect(lookSamples(report,rows,[{index:1,outfit}])).toEqual([[2,4,box]])
  expect(lookSamples(report,rows.filter(r=>r.start===4))).toEqual([[2,4,box]])
  expect(report).toEqual(before)
  expect(labels.V7).toBe('Captain')
})

it('rejects the wrong cut, stale results, duplicate indices and invalid descriptors atomically',()=>{
  const before=structuredClone(pending)
  for(const change of [{asset:'other'},{analysis:'bad'},{version:'other'},{project:'other'},
    {looks:[sample,sample]},{looks:[{index:3,outfit}]},{looks:[{index:2,outfit:[]}]},
    {looks:[{index:2,outfit:outfit.map(()=>NaN)}]},{looks:[{index:2,outfit,hair:[1]}]}]){
    expect(()=>finishLooks(report,pending,{...valid,...change})).toThrow()
  }
  expect(finishLooks(report,pending,valid).looks).toEqual([...pending.looks,sample])
  expect(pending).toEqual(before)
})

it('requires a second cue and local context to propose a new name and treats distant outfits as supporting evidence only',()=>{
  const row={id:'F1',start:4,end:4,box,speaking:false}
  const seed:ReviewFace={row,key:'F1:4',at:4,clip:'A',guesses:[],eligible:true}
  const anchor={...seed,row:{...row,start:2,end:2},at:2,anchor:'Pilot'}
  const refs=new Map([['pilot',[anchor]]])
  const wardrobe={current:lookIndex(report,[sample,{...sample,index:0}]),prior:[]}
  const wardrobeVotes=(r:ReviewFace,w:typeof wardrobe,a:typeof refs)=>wardrobeMatcher(w,a,s=>s)(r,['Pilot'])
  expect(wardrobeVotes(seed,wardrobe,refs).get('Pilot')?.independent).toBe(true)
  expect(wardrobeVotes({...seed,clip:'B'},wardrobe,refs).get('Pilot')?.independent).toBe(false)
  expect(wardrobeVotes(seed,{...wardrobe,current:lookIndex(report,[sample,{index:0,outfit}])},refs).get('Pilot')?.independent).toBe(false)
  expect(wardrobeVotes({...seed,clip:undefined},wardrobe,refs).get('Pilot')?.independent).toBe(false)
})

it('only a compatible paired Studio can claim a wardrobe job and the payload omits identities and audio',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const connection=await pair(Buffer.alloc(32,8).toString('base64'))
  const {channel,key}=connection
  const url='https://synthetic.invalid/video'
  vi.stubGlobal('fetch',async(path:string,options:RequestInit)=>{
    if(path.endsWith('/auth/me'))return Response.json({})
    const headers=new Headers(options.headers)
    if(headers.get('x-action')==='media')return Response.json({url})
    if(options.body)headers.set('content-length',String((options.body as Blob).size))
    return POST(new Request('https://preview.invalid/api/character-scan',{...options,headers}))
  })
  const signal=new AbortController().signal
  const looks=await lookRequest(report,lookSamples(report,indexReport(report).appearances))
  const jobTicket=await requestPass(looks,connection,signal,'looks')
  const send=(action:string,body?:Blob,cap='')=>fetch('https://preview.invalid/api/character-scan',{
    method:'POST',headers:{'x-action':action,'x-channel':channel,'x-scan':jobTicket.id,
      'x-character-looks':cap,'x-face-positions':'1','x-character-library':'3'},body})
  expect((await send('claim')).status).toBe(204)
  const claim=await send('claim',undefined,'1')
  expect(claim.headers.get('x-action')).toBe('looks-start')
  const packet=new Uint8Array(await claim.arrayBuffer())
  const payload=await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.slice(0,12),
    additionalData:Buffer.from('request:'+jobTicket.id)},key,packet.slice(12))
  expect(JSON.parse(Buffer.from(payload).toString())).toEqual({looks,url})
  expect(Object.keys(looks).sort()).toEqual(['analysis','asset','project','samples','schema','seconds','version'])
  await send('analyzing')
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const result={...valid,analysis:looks.analysis}
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from('result:'+jobTicket.id)},key,Buffer.from(JSON.stringify(result)))
  expect((await send('complete',new Blob([iv,encrypted]))).status).toBe(204)
  expect(await fetchPass(connection,jobTicket,signal,vi.fn(),'Checking wardrobe')).toEqual(result)
  expect((await send('clear')).status).toBe(204)
})

it('suggests from local corroborated evidence without auto-linking or overriding exclusions',async()=>{
  const {castEvidence}=await import('../cast-evidence')
  const {faceReview}=await import('../face-review')
  const index=indexReport(report)
  const lab={job,index,audio:true,labels:{F0:'Pilot'}}
  const items=castEvidence(lab,['F0','F1'].map(id=>[id,index.appearances.filter(r=>r.id===id)]),[],[])
  const wardrobe={current:lookIndex(report,[{...sample,index:0},{...sample,index:1},sample]),prior:[]}
  const scenes=[{start:0,end:6,characters:['Pilot']}]
  const reviewed=faceReview(items,lab,['Pilot'],[],[],[],scenes,[],[],wardrobe)
  expect(reviewed.get('F1:2')?.guesses).toEqual([])
  expect(reviewed.get('F1:4')?.guesses[0]).toMatchObject({name:'Pilot',visual:false})
  expect(faceReview(items,lab,[],[],[],[],scenes,[],[],wardrobe).get('F1:4')?.guesses).toEqual([])
  expect(faceReview(items,lab,['Pilot'],[],[{action:'reject',at:1,id:'F1',name:'Pilot'}],[],scenes,[],[],wardrobe).get('F1:4')?.guesses).toEqual([])
  expect(items[1].suggestion).toBe('')
  expect(lab.labels).toEqual({F0:'Pilot'})
})
