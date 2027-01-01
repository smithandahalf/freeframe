// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest'
import {POST} from '@/app/api/character-scan/route'
import {pair} from '../character-scan'
import {queueEnrollment} from '../studio-library'
import {changes,choice,reconcile} from '../project-characters'
vi.mock('../auth',()=>({getAccessToken:()=> 'test'}))
vi.mock('@/stores/auth-store',()=>({useAuthStore:{getState:()=>({})}}))
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs()})
const ref={kind:'face' as const,id:'b'.repeat(32)}
const local={...ref,name:'Guide'}
it('migrates once, accepts newer remote values, and preserves a conflicting original',()=>{
  const response={links:[{...local,rev:1}],cuts:[],conflicts:[],generation:1}
  expect(changes([local])).toEqual([{...local,expected:0,paused:false}])
  const {rows}=reconcile([local],response)
  expect(changes(rows)).toEqual([])
  const newer={...response,links:[{...local,name:'Reader',rev:2}]}
  expect(reconcile(rows,newer).rows[0].name).toBe('Reader')
  expect(reconcile([local],newer).collisions[0].local).toEqual(local)
  expect(changes([{...rows[0],name:''}])[0].expected).toBe(1)
  expect(choice(local)).toEqual(choice({...local,paused:false}))
})
it('queues encrypted enrollment across a preview restart, requires v3 and returns the receipt',async()=>{
  const fs=await import('node:fs/promises')
  const os=await import('node:os')
  const dir=await fs.mkdtemp(os.tmpdir()+'/ff-character-test-')
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  vi.stubEnv('FF_STUDIO_SPOOL',dir)
  vi.resetModules()
  let handler=(await import('@/app/api/character-scan/route')).POST
  const connection=await pair(Buffer.alloc(32,6).toString('base64'))
  const {key,channel}=connection
  async function relay(headers:Headers,body?:Blob){
    if(body)headers.set('content-length',String(body.size))
    return handler(new Request('https://synthetic.invalid/api/character-scan',{method:'POST',headers,body}))
  }
  let gen=1
  vi.stubGlobal('fetch',async(url:string,opts:RequestInit)=>{
    if(url.endsWith('/characters'))return Response.json({generation:gen})
    return relay(new Headers(opts.headers),opts.body as Blob)
  })
  try{
    const stale=await queueEnrollment(connection,'owner','film',1,[])
    expect(await stale()).toBeNull()
    gen=2
    const poll=await queueEnrollment(connection,'owner','film',2,[local])
    await expect(stale()).rejects.toThrow()
    vi.resetModules()
    handler=(await import('@/app/api/character-scan/route')).POST
    const claim=(version:string)=>relay(new Headers({'x-action':'claim','x-character-library':version,'x-channel':channel}))
    expect((await claim('2')).status).toBe(204)
    const reply=await claim('3')
    const scan=reply.headers.get('x-scan')
    const raw=new Uint8Array(await reply.arrayBuffer())
    const decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(0,12),additionalData:Buffer.from('request:'+scan)},key,raw.slice(12))
    expect(JSON.parse(Buffer.from(decoded).toString())).toEqual({library:{action:'enroll',generation:2,project:'film',references:[ref]}})
    const iv=crypto.getRandomValues(new Uint8Array(12))
    const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from('result:'+scan)},key,
      Buffer.from(JSON.stringify({references:[{...ref,state:'confirmed'}],unavailable:[]})))
    expect((await relay(new Headers({'x-channel':channel,'x-scan':scan!,'x-action':'complete'}),new Blob([iv,data]))).status).toBe(204)
    const again=await queueEnrollment(connection,'owner','film',2,[local])
    expect(await again()).toBe(0)
    expect((await claim('3')).status).toBe(204)
  }finally{await fs.rm(dir,{recursive:true,force:true})}
})
it('does not accept anonymous background jobs',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const headers={'x-channel':'b'.repeat(64),'x-scan':'a'.repeat(64),'x-action':'library-enroll'}
  expect((await POST(new Request('https://synthetic.invalid/',{method:'POST',headers}))).status).toBe(401)
})

it('combines only named timed samples within a shared scan in cut order',async()=>{
  const {sharedCast}=await import('../project-characters')
  const cast=sharedCast({labels:{F1:'Guide',F2:'Guide',V1:'Guide',V2:''},
    moments:{F1:[[4,4]],F2:[[0,0]],V1:[[1,2],[2,1]],V2:[[3,4]],F3:[[5,6]]}})
  expect(cast).toHaveLength(1)
  expect(cast[0].rows.map(r=>r.id)).toEqual(['F2','V1','F1'])
})
