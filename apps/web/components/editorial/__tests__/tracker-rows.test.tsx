import { prepareTracker } from '@/lib/tracker-entry'
import * as React from 'react'
import { fireEvent, render, act } from '@testing-library/react'
import { expect, it, vi, afterEach } from 'vitest'
import { TrackerRows } from '../tracker-rows'

afterEach(() => { vi.unstubAllGlobals() })

function Sheet({count}: {count: number}) {
  const list = React.useRef<HTMLDivElement>(null)
  const rows = Array.from({length:count}, (_,i) => ({id:String(i)}))
  return <div ref={list}><table><tbody>
    <TrackerRows rows={rows} list={list} selector="tr" estimate={60}
      pinned={row => row.id === '45'}
      anchor={(row, _, height) => <tr key={row.id} style={{height}} />}>
      {row => <tr key={row.id}><td><input defaultValue={row.id} /></td></tr>}
    </TrackerRows>
  </tbody></table></div>
}

it('mounts the far end on scroll, keeps the draft and pinned row, and prints everything', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const {container} = render(<Sheet count={200}/>)
  const list = container.firstElementChild!
  Object.defineProperty(list,'clientHeight',{value:360})
  Object.defineProperty(list,'scrollHeight',{value:12000})
  const scrollTo = vi.fn()
  Object.defineProperty(list,'scrollTo',{value:scrollTo})
  const rows = list.querySelectorAll('tr')
  expect(rows.length).toBe(200)
  rows.forEach((row,i) => {
    row.getBoundingClientRect = () => new DOMRect(0, i*60-list.scrollTop, 500, 60)
  })
  list.getBoundingClientRect = () => new DOMRect(0,0,500,360)
  const draft = rows[1].querySelector('input')!
  draft.focus()
  fireEvent.change(draft,{target:{value:'unfinished'}})
  list.scrollTop = 11640
  fireEvent.scroll(list)
  expect(scrollTo).toHaveBeenCalledWith({top:12000})
  expect(document.activeElement).toBe(draft)
  expect(draft.value).toBe('unfinished')
  expect(list.querySelectorAll('tr')[199].querySelector('input')?.value).toBe('199')
  expect(list.querySelectorAll('tr')[45].querySelector('input')?.value).toBe('45')
  expect(list.querySelectorAll('input').length).toBeLessThan(40)
  // A hidden WebKit window may change position without sending a scroll.
  list.scrollTop = 0
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(list.querySelectorAll('tr')[2].querySelector('input')?.value).toBe('2')
  expect(list.querySelectorAll('tr')[199].querySelector('input')).toBeNull()
  act(() => { window.dispatchEvent(new Event('beforeprint')) })
  expect(list.querySelectorAll('input')).toHaveLength(200)
  act(() => { window.dispatchEvent(new Event('afterprint')) })
  expect(list.querySelectorAll('input').length).toBeLessThan(40)
})

it('leaves small sheets intact and falls back to full rows without resize observation', () => {
  vi.stubGlobal('ResizeObserver', undefined)
  const {container,rerender} = render(<Sheet count={80}/>)
  expect(container.querySelectorAll('input')).toHaveLength(80)
  rerender(<Sheet count={30}/>)
  expect(container.querySelectorAll('input')).toHaveLength(30)
})

it('keeps a selected VFX occurrence mounted independently of other uses of that shot', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const rows = Array.from({ length: 100 }, (_, i) => ({ key: String(i), shot_id: 'repeat' }))
  function Shots() {
    const list = React.useRef<HTMLDivElement>(null)
    return <div ref={list}><table><tbody>
      <TrackerRows rows={rows} list={list} selector="tr" estimate={58}
        pinned={row => row.key === '90'}
        anchor={row => <tr key={row.key} />}>
        {row => <tr key={row.key}><td>{row.key}</td></tr>}
      </TrackerRows>
    </tbody></table></div>
  }
  const { container } = render(<Shots />)
  const anchors = container.querySelectorAll('tr')
  expect(anchors).toHaveLength(100)
  expect(anchors[90].textContent).toBe('90')
  expect(anchors[91].textContent).toBe('')
})

it('prepares a restored window in layout without waiting for a scroll or resize event', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  function Restored() {
    const list = React.useRef<HTMLDivElement>(null)
    const rows = Array.from({length:200}, (_,i) => ({id:String(i)}))
    React.useLayoutEffect(() => {
      const el = list.current!
      Object.defineProperty(el,'clientHeight',{value:360})
      Object.defineProperty(el,'scrollHeight',{value:12000})
      el.scrollTop = 6000
      el.getBoundingClientRect = () => new DOMRect(0,0,500,360)
      el.querySelectorAll('tr').forEach((row,i) => {
        row.getBoundingClientRect = () => new DOMRect(0,i*60-el.scrollTop,500,60)
      })
      prepareTracker(list)
    }, [])
    return <div ref={list}><table><tbody>
      <TrackerRows rows={rows} list={list} selector="tr" estimate={60}
        pinned={()=>false} anchor={row => <tr key={row.id}/>}>
        {row => <tr key={row.id}><td>{row.id}</td></tr>}
      </TrackerRows>
    </tbody></table></div>
  }
  const {container}=render(<Restored/>)
  const rows=container.querySelectorAll('tr')
  expect(rows[0].textContent).toBe('')
  expect(rows[103].textContent).toBe('103')
})
