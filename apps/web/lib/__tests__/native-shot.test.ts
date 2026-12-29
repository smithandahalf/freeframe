import { afterEach, expect, it, vi } from 'vitest'
import { lease } from '../playback-lease'
import { openNative } from '../native-shot'

vi.mock('../playback-lease', () => ({ lease: vi.fn(), protectedPlayback:true }))
afterEach(() => { document.body.replaceChildren(); vi.resetAllMocks() })

function setup() {
  const v = document.createElement('video')
  v.dataset.workspaceKey = 'cut/older'
  Object.defineProperties(v, { readyState: { value: 4 }, duration: { value: 10 } })
  document.body.append(v)
  const shot = { asset: 'cut', version: 'older', key: 'selected', start: 1.02, frames: 7, fps: 24 }
  return { v, shot }
}

it.each([7, 35])('leases only the active version for %i frames without passing a URL', async frames => {
  const {v, shot} = setup()
  vi.mocked(lease).mockResolvedValue({url:'private'})
  expect(lease).not.toHaveBeenCalled()
  expect(await openNative(v, {...shot, frames}, () => true)).toEqual({
    frames, start:1.02, asset:'cut', version:'older', duration:10, fps:24,
  })
  expect(lease).toHaveBeenCalledWith('cut','older',true)
})

it('discards a pending request after navigation and refuses mismatched media', async () => {
  const {v,shot} = setup()
  expect(await openNative(v, {...shot,version:undefined}, () => true)).toBeNull()
  const result = openNative(v,shot, () => true)
  v.dataset.workspaceKey = 'cut/newer'
  expect(await result).toBeNull()
  expect(await openNative(v,shot, () => true)).toBeNull()
  expect(lease).toHaveBeenCalledTimes(1)
})
