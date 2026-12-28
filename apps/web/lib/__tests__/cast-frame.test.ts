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

it('reuses a precise frame across cards and Find face, but respects retries, accounts and expiry',async()=>{
  vi.useFakeTimers()
  const {signal}=new AbortController()
  const account=(sub:string)=>localStorage.setItem('ff_access_token','x.'+btoa(JSON.stringify({sub}))+'.x')
  post.mockResolvedValue(jpeg)
  try {
    account('one')
    await castFrame('film','v',100,signal)
    for(let i=0;i<20;i++)await still(report,100,signal)
    expect(post).toHaveBeenCalledTimes(1)
    await castFrame('film','v',100.001,signal)
    await castFrame('film','other',100,signal)
    await castFrame('film','v',100,signal,true)
    expect(post).toHaveBeenCalledTimes(4)
    account('two')
    await castFrame('film','v',100,signal)
    await vi.advanceTimersByTimeAsync(120001)
    await castFrame('film','v',100,signal)
    expect(post).toHaveBeenCalledTimes(6)
  }finally{localStorage.removeItem('ff_access_token')}
})

it('evicts old pictures and never queues a pre-cancelled preview',async()=>{
  const controller=new AbortController()
  const frame=(time:number)=>castFrame('film','large',time,controller.signal)
  localStorage.setItem('ff_access_token','x.'+btoa(JSON.stringify({sub:'viewer'}))+'.x')
  try{
    post.mockResolvedValue(jpeg)
    for(let t=0;t<49;t++)await frame(t)
    await frame(48)
    expect(post).toHaveBeenCalledTimes(49)
    await frame(0)
    expect(post).toHaveBeenCalledTimes(50)
    controller.abort()
    await expect(frame(48)).rejects.toMatchObject({name:'AbortError'})
  }finally{localStorage.removeItem('ff_access_token')}
})

it('reserves a slot for visible work and promotes a waiting preload',async()=>{
  const signal=new AbortController().signal
  const release:(()=>void)[]=[]
  post.mockImplementation(()=>new Promise(resolve=>release.push(()=>resolve(jpeg))))
  const first=castFrame('near','v',1,signal,false,true)
  const second=castFrame('near','v',2,signal,false,true)
  const third=castFrame('near','v',3,signal,false,true)
  expect(post).toHaveBeenCalledTimes(1)
  const visible=castFrame('near','v',3,signal)
  expect(post.mock.calls[1][1]).toMatchObject({target:3})
  release[1]()
  await Promise.all([third,visible])
  expect(post).toHaveBeenCalledTimes(2)
  release[0]()
  await first
  expect(post.mock.calls[2][1]).toMatchObject({target:2})
  release[2]()
  await second
})
