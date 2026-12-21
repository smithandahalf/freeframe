/** The Mac app's keep-awake, from the page's side (fork). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { KEEPALIVE_MS, __resetNativeUploads, nativeKeepsAwake, setUploadsActive } from '@/lib/native-uploads'

const w = window as unknown as { __reviewApp?: number; webkit?: unknown }

beforeEach(() => {
  vi.useFakeTimers()
  __resetNativeUploads()
})
afterEach(() => {
  delete w.__reviewApp
  delete w.webkit
  vi.useRealTimers()
})

function app(version: number) {
  const postMessage = vi.fn()
  w.__reviewApp = version
  w.webkit = { messageHandlers: { freeframe: { postMessage } } }
  return postMessage
}

describe('the Mac app keeps the computer awake for uploads', () => {
  it('only in an app new enough (4+); a browser and older builds do nothing', () => {
    expect(nativeKeepsAwake()).toBe(false)
    const old = app(3)
    setUploadsActive(true)
    expect(old).not.toHaveBeenCalled()
    expect(nativeKeepsAwake()).toBe(false)
    __resetNativeUploads()
    app(4)
    expect(nativeKeepsAwake()).toBe(true)
  })

  it('says so when it changes, and keeps saying so while active', () => {
    const post = app(4)
    setUploadsActive(true)
    setUploadsActive(true)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenLastCalledWith({ kind: 'uploads', active: true, why: 'change' })
    vi.advanceTimersByTime(KEEPALIVE_MS * 2)
    expect(post).toHaveBeenCalledTimes(3)
    expect(post).toHaveBeenLastCalledWith({ kind: 'uploads', active: true, why: 'keepalive' })
    setUploadsActive(false)
    expect(post).toHaveBeenLastCalledWith({ kind: 'uploads', active: false, why: 'change' })
    vi.advanceTimersByTime(KEEPALIVE_MS * 3)
    expect(post).toHaveBeenCalledTimes(4) // no keepalive once done
  })
})
