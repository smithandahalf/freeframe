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
  expect(document.activeElement).toBe(draft)
  expect(draft.value).toBe('unfinished')
  expect(list.querySelectorAll('tr')[199].querySelector('input')?.value).toBe('199')
  expect(list.querySelectorAll('tr')[45].querySelector('input')?.value).toBe('45')
  expect(list.querySelectorAll('input').length).toBeLessThan(40)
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
