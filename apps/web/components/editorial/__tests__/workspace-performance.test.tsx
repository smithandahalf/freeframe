import {afterEach,expect,it,vi} from 'vitest'
import {act,renderHook} from '@testing-library/react'
import {finishSwitch,frames,observeResources,requests,resetPerformance,startSwitch,switches} from '@/lib/workspace-performance'
import {useToolValue} from '@/hooks/use-tool-value'
afterEach(()=>{resetPerformance();vi.unstubAllGlobals();vi.unstubAllEnvs();localStorage.removeItem('ff_access_token')})

it('records only completed switches, bounded counts and safe request labels',()=>{
  let emit!:(batch:unknown)=>void
  const disconnect=vi.fn()
  vi.stubGlobal('PerformanceObserver',class{
    constructor(cb:typeof emit){emit=cb}
    observe(){}
    disconnect=disconnect
  })
  const stop=observeResources()
  startSwitch('adr')
  finishSwitch('vfx')
  expect(switches).toHaveLength(0)
  finishSwitch('adr')
  expect(switches[0].name).toBe('ADR')
  emit({getEntries:()=>Array(100).fill({name:'https://private/api/assets/private/frame?token=secret',duration:700})})
  expect(frames).toHaveLength(60)
  expect(requests).toHaveLength(60)
  expect(JSON.stringify(requests)).not.toMatch(/private|secret/)
  stop?.()
  expect(disconnect).toHaveBeenCalled()
  resetPerformance()
  expect(requests.length+frames.length+switches.length).toBe(0)
})

it('restores a filter only for its own cut and viewer',()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  const login=(sub:string)=>localStorage.setItem('ff_access_token','x.'+btoa(JSON.stringify({sub}))+'.x')
  login('owner')
  const useFilter=(key:string)=>useToolValue(key,'')
  const first=renderHook(()=>useFilter('cut1'))
  act(()=>first.result.current[1]('scene'))
  first.unmount()
  const next=renderHook(useFilter,{initialProps:'cut2'})
  expect(next.result.current[0]).toBe('')
  next.rerender('cut1')
  expect(next.result.current[0]).toBe('scene')
  login('other')
  next.rerender('cut1')
  expect(next.result.current[0]).toBe('')
})
