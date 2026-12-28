import * as React from 'react'
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TranscriptRows } from '../transcript-rows'

const rows = Array.from({ length: 2000 }, (_, i) => ({ i, text: 'Line ' + i }))

function List({ lines = rows, pinned = [] }: { lines?: typeof rows; pinned?: number[] }) {
  return (
    <div>
      <TranscriptRows rows={lines} pinned={pinned} hasSpeakers>
        {(s) => <button key={s.i} data-seg={s.i}>{s.text}</button>}
      </TranscriptRows>
    </div>
  )
}

afterEach(() => { vi.unstubAllGlobals() })

function observers() {
  let update: (entries: Partial<IntersectionObserverEntry>[]) => void
  const disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: typeof update) { update = cb }
    observe() {}
    disconnect = disconnect
  })
  return {
    disconnect,
    move: (el: HTMLElement, index: number) => act(() => {
      update(Array.from(el.querySelectorAll('[data-group]'), (target, i) => ({
        target, isIntersecting: i === index,
      })))
    }),
  }
}

it('bounds the mounted controls on a feature, keeps distant targets and disconnects on exit', () => {
  const { move, disconnect } = observers()
  const { container, getByText, queryByText, rerender, unmount } = render(<List pinned={[1999]} />)
  expect(container.querySelectorAll('button').length).toBeLessThan(70)
  expect(getByText('Line 1999')).toBeTruthy()
  move(container, 50)
  expect(queryByText('Line 0')).toBeNull()
  expect(getByText('Line 800')).toBeTruthy()
  expect(getByText('Line 1999')).toBeTruthy()
  rerender(<List pinned={[1777]} />)
  expect(getByText('Line 1777')).toBeTruthy()
  expect(queryByText('Line 1999')).toBeNull()
  unmount()
  expect(disconnect).toHaveBeenCalled()
})

it('keeps focused controls mounted and uses original indices after filtering', () => {
  const { move } = observers()
  const { container, getByText, queryByText, rerender } = render(<List />)
  fireEvent.focusIn(getByText('Line 3'))
  move(container, 50)
  expect(getByText('Line 3')).toBeTruthy()
  fireEvent.focusOut(getByText('Line 3'))
  expect(queryByText('Line 3')).toBeNull()
  rerender(<List lines={rows.filter((r) => r.i % 2 === 1)} pinned={[1889]} />)
  expect(getByText('Line 1889').getAttribute('data-seg')).toBe('1889')
  rerender(<List lines={rows.slice(99, 101)} />)
  expect(container.querySelectorAll('button')).toHaveLength(2)
  expect(getByText('Line 99')).toBeTruthy()
})

it('renders all lines if the browser cannot observe visibility', () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  const { container } = render(<List lines={rows.slice(0, 80)} />)
  expect(container.querySelectorAll('button')).toHaveLength(80)
})

it('prints every filtered line and restores the small window afterwards',()=>{
  observers()
  const {container}=render(<List lines={rows.slice(0,120)}/>)
  act(()=>{window.dispatchEvent(new Event('beforeprint'))})
  expect(container.querySelectorAll('button')).toHaveLength(120)
  act(()=>{window.dispatchEvent(new Event('afterprint'))})
  expect(container.querySelectorAll('button')).toHaveLength(32)
})
