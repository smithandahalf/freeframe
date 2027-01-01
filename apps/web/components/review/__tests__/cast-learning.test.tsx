import {act,renderHook} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {useCastLearning} from '../use-cast-learning'
import type {Lab} from '@/lib/character-session'

const studio=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/cast-learning',()=>({
  previousExamples:async()=>[], groupEvidence:()=>[{}],
  makePlan:async()=>({blocked:new Set(),examples:new Map([['face','Guide']]),
    request:{targets:[{}],confirmed:[{}],unanimous:[]}}),
  refreshMatches:studio
}))
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs()})

it('refreshes on opening and editing, ignores a stale match after undo and does not refresh on sync receipts',async()=>{
  vi.stubEnv('NEXT_PUBLIC_BASE_PATH','/workspace-preview')
  vi.useFakeTimers()
  const input={owner:'owner',project:'film',archiveId:'cut',stored:[],connection:{channel:'paired',key:{} as CryptoKey},
    lab:{archive:{savedAt:1},report:{},labels:{F0:'Guide'}} as unknown as Lab,history:[],enabled:true}
  const first=Promise.withResolvers<{matches:Map<string,string>;missing:number;unavailable:number}>()
  studio.mockReturnValueOnce(first.promise).mockResolvedValue({matches:new Map(),missing:0,unavailable:0})
  const view=renderHook(props=>useCastLearning(props),{initialProps:input})
  await act(()=>vi.advanceTimersByTimeAsync(1300))
  expect(studio).toHaveBeenCalledTimes(1)
  const undo={...input,lab:{...input.lab,labels:{}}}
  view.rerender(undo)
  expect(studio.mock.calls[0][2].aborted).toBe(true)
  await act(async()=>{first.resolve({matches:new Map([['F1','Guide']]),missing:0,unavailable:0});await vi.advanceTimersByTimeAsync(1400)})
  expect(view.result.current.result?.matches?.size).toBe(0)
  view.rerender({...undo,stored:[],history:[],lab:{...undo.lab,labels:{}}})
  await act(()=>vi.advanceTimersByTimeAsync(2000))
  expect(studio).toHaveBeenCalledTimes(2)
  act(()=>view.result.current.retry())
  await act(()=>vi.advanceTimersByTimeAsync(1))
  expect(studio).toHaveBeenCalledTimes(3)
  view.unmount()
})
