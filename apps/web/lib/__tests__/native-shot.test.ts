import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../api'
import { bindNativeShot } from '../native-shot'

vi.mock('../api', () => ({ api: { get: vi.fn() } }))
afterEach(() => { document.body.replaceChildren(); vi.resetAllMocks() })

function setup() {
  const root = document.createElement('div') as HTMLDivElement & {
    ffNativeShot?: (sign: boolean) => Promise<unknown>
  }
  root.dataset.inlineShot = 'selected'
  const v = document.createElement('video')
  v.dataset.workspaceKey = 'cut/older'
  Object.defineProperties(v, { readyState: { value: 4 }, duration: { value: 10 } })
  document.body.append(root, v)
  const shot = { asset: 'cut', version: 'older', key: 'selected', start: 1.02, frames: 7, fps: 24 }
  return { root, v, shot }
}

it.each([7, 35])('signs only the active version on demand for %i frames', async frames => {
  const { root, v, shot } = setup()
  const clear = bindNativeShot(root, v, { ...shot, frames })
  expect(await root.ffNativeShot!(false)).toMatchObject({ frames, start: 1.02 })
  expect(api.get).not.toHaveBeenCalled()
  vi.mocked(api.get).mockResolvedValue({ url: 'signed' })
  expect(await root.ffNativeShot!(true)).toMatchObject({ frames, url: 'signed' })
  expect(api.get).toHaveBeenCalledWith('/assets/cut/stream?download=true&rendition=transcode&version_id=older')
  clear!()
  expect(root.ffNativeShot).toBeUndefined()
})

it('discards a pending request after navigation and refuses mismatched media', async () => {
  const { root, v, shot } = setup()
  expect(bindNativeShot(root, v, { ...shot, version: undefined })).toBeUndefined()
  const clear = bindNativeShot(root, v, shot)
  vi.mocked(api.get).mockResolvedValue({ url: 'signed' })
  const result = root.ffNativeShot!(true)
  clear!()
  expect(await result).toBeNull()
  bindNativeShot(root, v, shot)
  v.dataset.workspaceKey = 'cut/newer'
  expect(await root.ffNativeShot!(true)).toBeNull()
  expect(api.get).toHaveBeenCalledTimes(1)
})
