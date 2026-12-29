import { expect, it, vi } from 'vitest'
import { whenPicturesReady } from '../pending-change'

function picture() {
  const element = document.createElement('video')
  return { element, arrive() {
    Object.defineProperty(element, 'readyState', { value: 2 })
    element.dispatchEvent(new Event('loadeddata'))
  }}
}

it('retains just the latest change until both cuts have pictures', () => {
  const a = picture(), b = picture()
  const cuts = [a.element, b.element]
  const first = vi.fn(), latest = vi.fn()
  const cancel = whenPicturesReady(cuts, first)
  b.arrive()
  expect(first).not.toHaveBeenCalled()
  cancel()
  whenPicturesReady(cuts, latest)
  expect(latest).not.toHaveBeenCalled()
  a.arrive()
  b.element.dispatchEvent(new Event('canplay'))
  expect(latest).toHaveBeenCalledOnce()
  expect(first).not.toHaveBeenCalled()
})

it('leaves a new cut alone after navigation and applies immediately when ready', () => {
  const video = picture()
  const go = vi.fn()
  whenPicturesReady([video.element], go)()
  video.arrive()
  expect(go).not.toHaveBeenCalled()
  whenPicturesReady([video.element], go)
  expect(go).toHaveBeenCalledOnce()
})
