import * as React from 'react'
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SWRConfig } from 'swr'
import { useReviewStore } from '@/stores/review-store'
import { TranscriptPanel } from '../transcript-panel'

vi.mock('@/components/review/tools-menu', () => ({ OpenWorkspaceButton: () => null }))
vi.mock('@/components/review/smart-cleanup', () => ({ SmartCleanup: () => null }))
vi.mock('@/stores/upload-store', () => ({ useUploadStore: () => [null, null, 0] }))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn() } }))

const speakers = Array.from({ length: 40 }, (_, i) => 'Speaker ' + i)
const segments = Array.from({ length: 2000 }, (_, i) => ({
  text: 'Dialogue ' + i,
  start: i * 3,
  end: i * 3 + 2,
  speaker: speakers[i % speakers.length],
}))

afterEach(() => {
  vi.unstubAllGlobals()
  act(() => { useReviewStore.setState({ playheadTime: 0, seekTarget: null }) })
})

it.each([true, false])('bounds speaker menus and skips same-line renders (standalone=%s)', (keyboard) => {
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    disconnect() {}
  })
  const fallback = {
    '/assets/film/versions/v1/transcript': { status: 'ready', segments, speakers, enabled: true },
  }
  const renderCount = vi.fn()
  const { container, getByPlaceholderText } = render(
    <SWRConfig value={{ provider: () => new Map(), fallback, revalidateOnMount: false }}>
      <React.Profiler id="transcript" onRender={renderCount}>
        <TranscriptPanel assetId="film" versionId="v1" canRequest keyboard={keyboard} />
      </React.Profiler>
    </SWRConfig>,
  )
  const menus = () => container.querySelectorAll('select[aria-label="Speaker of this line"]')
  const row = (i: number) => container.querySelector(`[data-seg="${i}"]`)
  expect(menus().length).toBeGreaterThan(0)
  expect(menus().length).toBeLessThan(70)
  act(() => { useReviewStore.getState().setPlayheadTime(1888 * 3) })
  expect(row(1888)).toHaveAttribute('data-selected')
  renderCount.mockClear()
  for (let i = 1; i <= 5; ++i) {
    act(() => { useReviewStore.getState().setPlayheadTime(1888 * 3 + i / 5) })
  }
  expect(renderCount).not.toHaveBeenCalled()
  expect(menus().length).toBeLessThan(70)

  fireEvent.change(getByPlaceholderText('Search the transcript'), { target: { value: 'Dialogue 1999' } })
  expect(menus()).toHaveLength(1)
  fireEvent.click(row(1999)!)
  expect(useReviewStore.getState().seekTarget?.time).toBe(1999 * 3)
})

it('releases a single edit target in a gap and follows speech without moving an explicit selection', () => {
  const fallback = {
    '/assets/film/versions/v1/transcript': { status: 'ready', segments: segments.slice(0, 6), speakers, enabled: true },
  }
  const { container } = render(
    <SWRConfig value={{ provider: () => new Map(), fallback, revalidateOnMount: false }}>
      <TranscriptPanel assetId="film" versionId="v1" canRequest keyboard />
    </SWRConfig>,
  )
  const row = (i: number) => container.querySelector('[data-seg="' + i + '"]')!
  const lit = () => Array.from(container.querySelectorAll('[data-seg][data-selected]'), el => el.getAttribute('data-seg'))
  const at = (t: number) => act(() => useReviewStore.getState().setPlayheadTime(t))
  fireEvent.click(row(1))
  expect(lit()).toEqual(['1'])
  at(5)
  expect(lit()).toEqual([])
  expect(container.querySelector('[aria-label="Clear selection"]')).toBeNull()
  at(6.1)
  expect(lit()).toEqual(['2'])
  fireEvent.keyDown(document.body, { key: 'ArrowDown' })
  expect(useReviewStore.getState().seekTarget?.time).toBe(9)
  expect(lit()).toEqual(['3'])
  fireEvent.click(row(4), { shiftKey: true })
  at(15.1)
  expect(lit()).toEqual(['3', '4'])
  fireEvent.click(row(3), { ctrlKey: true })
  at(0.5)
  expect(lit()).toEqual(['4'])
})

it.each([true, false])('keeps a gap marker separate from a selection (workspace %s)', keyboard => {
  const fallback = {
    '/assets/film/versions/v1/transcript': { status:'ready', segments:segments.slice(1,4), speakers, enabled:true },
  }
  const { container } = render(
    <SWRConfig value={{ provider: () => new Map(), fallback, revalidateOnMount: false }}>
      <TranscriptPanel assetId="film" versionId="v1" canRequest keyboard={keyboard} />
    </SWRConfig>,
  )
  const at = (t: number) => act(() => useReviewStore.getState().setPlayheadTime(t))
  const marker = () => container.querySelector('[data-gap-position]')
  const rule = () => marker()?.querySelector<HTMLElement>('[data-gap-countdown]')
  at(1.5)
  expect(marker()?.closest('[data-seg]')).toHaveAttribute('data-seg','0')
  const line = rule()
  expect(line?.style.transform).toBe('scaleX(0.5)')
  at(2.25)
  expect(rule()).toBe(line)
  expect(rule()?.style.transform).toBe('scaleX(0.25)')
  at(0.75)
  expect(rule()?.style.transform).toBe('scaleX(0.75)')
  at(3.5)
  expect(marker()).toBeNull()
  at(5.5)
  expect(marker()?.closest('[data-seg]')).toHaveAttribute('data-seg','1')
  expect(container.querySelector('[data-seg][data-selected]')).toBeNull()
  expect(rule()).toBeNull()
  at(6)
  expect(marker()).toBeNull()
  at(12)
  expect(marker()).toHaveAttribute('data-gap-position','after')
  expect(rule()).toBeNull()
  expect(useReviewStore.getState().seekTarget).toBeNull()
})

it('keeps the query and original line indexes across the screenplay toggle',()=>{
  const fallback={'/assets/film/versions/v1/transcript':{status:'ready',segments:segments.slice(0,8),speakers,enabled:true}}
  act(()=>useReviewStore.setState({currentAsset:{id:'film',project_id:'p'} as NonNullable<ReturnType<typeof useReviewStore.getState>['currentAsset']>}))
  const ui=render(<SWRConfig value={{provider:()=>new Map(),fallback,revalidateOnMount:false}}>
    <TranscriptPanel assetId="film" versionId="v1" canRequest keyboard audition={vi.fn()}/>
  </SWRConfig>)
  const search=ui.getByLabelText('Search the transcript')
  fireEvent.change(search,{target:{value:'Dialogue 7'}})
  fireEvent.click(ui.getByText('Screenplay'))
  expect(ui.getByLabelText('Search the transcript')).toBe(search)
  expect(ui.container.querySelector('[data-reading="7"]')).toHaveTextContent('Dialogue 7')
  expect(ui.container.querySelector('[data-reading="0"]')).toBeNull()
  const select=ui.getByLabelText('Speaker of line 8')
  fireEvent.focus(select)
  expect(select.querySelectorAll('option')).toHaveLength(42)
  fireEvent.click(ui.getByText('Transcript'))
  expect(search).toHaveValue('Dialogue 7')
  expect(ui.container.querySelector('[data-seg="7"]')).toBeTruthy()
  act(()=>useReviewStore.setState({currentAsset:null}))
})
