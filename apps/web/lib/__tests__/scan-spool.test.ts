// @vitest-environment node
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { stageProgress } from '../character-scan'

const channel='a'.repeat(64)
const id='b'.repeat(64)
const body=new Blob([new Uint8Array(99).fill(7)])
const reload=async()=>{
  vi.resetModules()
  const {POST}=await import('@/app/api/character-scan/route')
  return (action:string,scan=id,data?:Blob,extra:Record<string,string>={})=>POST(new Request('https://preview.invalid/scan',{
    method:'POST',body:data,headers:{'content-length':String(data?.size??0),'x-action':action,'x-scan':scan,
      'x-channel':channel,authorization:'Bearer mock',...extra}
  }))
}
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.useRealTimers()})

it('resumes after process restarts without browser polls and preserves uncollected results across cuts',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'studio-test-'))
  try{
    vi.useFakeTimers()
    vi.stubEnv('FF_STUDIO_SPOOL',dir)
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
    vi.stubGlobal('fetch',async()=>Response.json({}))
    let post=await reload()
    expect((await post('start',id,body)).status).toBe(201)
    post=await reload()
    expect((await post('claim','')).headers.get('x-scan')).toBe(id)
    for(let i=0;i<5;i++){
      vi.advanceTimersByTime(60000)
      expect((await post('analyzing',id,undefined,{'x-stage':'picture','x-percent':String(i*10)})).status).toBe(204)
    }
    post=await reload()
    const result=await post('poll')
    expect(stageProgress(await result.text(),result.headers,5)).toEqual({message:'Analyzing faces',percent:40,started:5})
    expect((await post('complete',id,body)).status).toBe(204)
    vi.advanceTimersByTime(86400000)
    post=await reload()
    const next='c'.repeat(64)
    expect((await post('start',next,body)).status).toBe(201)
    expect((await post('claim','')).headers.get('x-scan')).toBe(next)
    expect(await (await post('poll')).arrayBuffer()).toEqual(await body.arrayBuffer())
    expect((await post('clear')).status).toBe(204)
    expect((await post('poll')).status).toBe(410)
    expect((await post('poll',next)).status).toBe(202)
    await post('clear',next)
    expect((await post('analyzing',next)).status).toBe(410)
    expect(readdirSync(dir)).toHaveLength(0)
  }finally{rmSync(dir,{recursive:true,force:true})}
})
it('does not manufacture percentages when the scanner has no measurements',()=>{
  expect(stageProgress('analyzing',new Headers({'x-stage':'voice'}),1).percent).toBeUndefined()
  expect(stageProgress('downloading',new Headers({'x-percent':'101'}),1).percent).toBeUndefined()
})
