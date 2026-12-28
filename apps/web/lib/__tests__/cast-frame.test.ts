import {afterEach,expect,it,vi} from 'vitest'
import {api} from '../api'
import {castFrame} from '../cast-frame'
import {still} from '../find-face'
import type {Report} from '../character-lab'

vi.mock('../api',()=>({api:{post:vi.fn()}}))
const post=vi.mocked(api.post)
const jpeg={url:'data:image/jpeg;base64,abc'}
const report={job:{asset:'film',version:'v'}} as Report
afterEach(()=>{vi.useRealTimers();post.mockReset()})

it('shares both slots with Find face, coalesces matching requests and drops queued cards after scrolling away',async()=>{
  const active=new AbortController()
  const stale=new AbortController()
  const release:(()=>void)[]=[]
  post.mockImplementation(()=>new Promise(resolve=>release.push(()=>resolve(jpeg))))
  const card=(t:number)=>castFrame('film','v',t,stale.signal)
  const first=card(1),second=card(2),third=card(3)
  const skipped=expect(third).rejects.toMatchObject({name:'AbortError'})
  const match=still(report,1,active.signal)
  const next=still(report,4,active.signal)
  expect(post).toHaveBeenCalledTimes(2)
  stale.abort()
  release[0]()
  await skipped
  expect(post).toHaveBeenCalledTimes(3)
  expect(post.mock.calls[2][1]).toMatchObject({target:4})
  release[1]()
  release[2]()
  await Promise.all([first,second])
  expect(await match).toEqual({at:1,jpeg:'abc'})
  expect(await next).toEqual({at:4,jpeg:'abc'})
})

it('retries temporary failures without blocking other frames or repeating permission errors',async()=>{
  vi.useFakeTimers()
  const {signal}=new AbortController()
  post.mockRejectedValueOnce({status:503}).mockResolvedValueOnce(jpeg).mockRejectedValueOnce({status:502}).mockResolvedValueOnce(jpeg)
  const slow=castFrame('film','v',5,signal)
  expect(await castFrame('film','other',5,signal)).toBe(jpeg.url)
  await vi.runAllTimersAsync()
  expect(await slow).toBe(jpeg.url)
  post.mockRejectedValueOnce({status:403})
  await expect(castFrame('film','v',6,signal)).rejects.toMatchObject({status:403})
  expect(post).toHaveBeenCalledTimes(5)
})
