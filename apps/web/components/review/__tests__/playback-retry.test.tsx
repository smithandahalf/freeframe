import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PlaybackRetry } from '../playback-retry'

afterEach(() => vi.useRealTimers())

it('limits automatic retries across repeated decoder failures and allows manual retry', () => {
  vi.useFakeTimers()
  const retry = vi.fn()
  const outage = <PlaybackRetry failure="Playlist error: private-url" automatic retry={retry} />
  const view = render(outage)
  expect(screen.getByText(/Playlist · Automatic retries/)).toBeTruthy()
  expect(document.body.textContent).not.toContain('private-url')
  for (const delay of [2500, 6000, 15000]) {
    act(() => vi.advanceTimersByTime(delay))
    view.rerender(<PlaybackRetry automatic retry={retry} />)
    view.rerender(outage)
  }
  act(() => vi.advanceTimersByTime(60000))
  expect(retry).toHaveBeenCalledTimes(3)
  fireEvent.click(screen.getByRole('button', { name: 'Retry playback' }))
  expect(retry).toHaveBeenCalledTimes(4)
})

it('does not retry after a stream recovers', () => {
  vi.useFakeTimers()
  const retry = vi.fn()
  const view = render(<PlaybackRetry failure="Segment error" automatic retry={retry} />)
  view.rerender(<PlaybackRetry automatic retry={retry} />)
  act(() => vi.advanceTimersByTime(60000))
  expect(retry).not.toHaveBeenCalled()
})
