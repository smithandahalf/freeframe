import {expect,it,vi} from 'vitest'
import {watchVisibility} from '../watch-visibility'

it('shares observers by distance and drops late reports for detached rows',()=>{
  const events:IntersectionObserverCallback[]=[]
  const disconnect=vi.fn()
  vi.stubGlobal('IntersectionObserver',class {
    constructor(callback:IntersectionObserverCallback){events.push(callback)}
    observe(){} unobserve(){} disconnect=disconnect
  })
  try{
    const a=document.createElement('div'),b=document.createElement('div')
    const first=vi.fn(),second=vi.fn()
    const release=watchVisibility(a,first),stop=watchVisibility(b,second),warm=watchVisibility(b,second,'200px')
    expect(events).toHaveLength(2)
    release()
    events[0]([a,b].map(target=>({target,isIntersecting:true} as unknown as IntersectionObserverEntry)),{} as IntersectionObserver)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith(true)
    expect(disconnect).not.toHaveBeenCalled()
    stop();warm()
    expect(disconnect).toHaveBeenCalledTimes(2)
  }finally{vi.unstubAllGlobals()}
})
