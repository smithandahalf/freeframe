import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isCancelled, LiveError, publish, untilConnected, watch } from '../live'

/** A stand-in RTCPeerConnection: signalling steps resolve at once, and the
 *  connection state is whatever the test sets. */
class FakePC extends EventTarget {
  static last: FakePC | null = null
  connectionState: RTCPeerConnectionState = 'new'
  iceGatheringState: RTCIceGatheringState = 'complete'
  localDescription: { sdp: string } | null = null
  closed = false
  constructor() {
    super()
    FakePC.last = this
  }
  addTransceiver() {
    return { receiver: {} }
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0' }
  }
  async setLocalDescription(d: { sdp: string }) {
    this.localDescription = d
  }
  async setRemoteDescription() {}
  close() {
    this.closed = true
    this.setState('closed')
  }
  setState(s: RTCPeerConnectionState) {
    this.connectionState = s
    this.dispatchEvent(new Event('connectionstatechange'))
  }
}

const answer = () =>
  new Response('v=0', { status: 201, headers: { Location: '/whip/x/session/1' } })

/** A fetch that never answers until aborted, like a server that hung. */
const hangingFetch = vi.fn((_url: string, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  }),
)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('RTCPeerConnection', FakePC)
  vi.stubGlobal('MediaStream', class { addTrack() {} })
  FakePC.last = null
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  hangingFetch.mockClear()
})

const media = { getTracks: () => [] } as unknown as MediaStream

describe('negotiate deadlines', () => {
  it('a server that never answers is a timeout, not a cancellation', async () => {
    vi.stubGlobal('fetch', hangingFetch)
    const p = publish('/live-media/p/x/cam-1', 't', [], media, false, false, { timeoutMs: 5000 })
    const seen = p.catch((e) => e)
    await vi.advanceTimersByTimeAsync(5001)
    const err = await seen
    expect(err).toBeInstanceOf(LiveError)
    expect((err as LiveError).kind).toBe('timeout')
    expect(isCancelled(err)).toBe(false)
    expect(FakePC.last?.closed).toBe(true)
  })

  it('an answer whose body never finishes is a timeout too', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_u: string, init?: RequestInit) => {
        const body = new ReadableStream({
          start(c) {
            init?.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')))
          },
        })
        return new Response(body, { status: 201 })
      }),
    )
    const p = watch('/live-media/p/x/program', 't', [], () => {}, false, { timeoutMs: 4000 })
    const seen = p.catch((e) => e)
    await vi.advanceTimersByTimeAsync(4001)
    const err = await seen
    expect((err as LiveError).kind).toBe('timeout')
  })

  it('leaving on purpose is a cancellation, never a timeout', async () => {
    vi.stubGlobal('fetch', hangingFetch)
    const ctl = new AbortController()
    const p = publish('/live-media/p/x/cam-1', 't', [], media, false, false, { timeoutMs: 5000, signal: ctl.signal })
    const seen = p.catch((e) => e)
    await vi.advanceTimersByTimeAsync(100)
    ctl.abort()
    const err = await seen
    expect(isCancelled(err)).toBe(true)
    expect(err).not.toBeInstanceOf(LiveError)
  })

  it('an already-cancelled setup never reaches the server', async () => {
    const f = vi.fn(async () => answer())
    vi.stubGlobal('fetch', f)
    const ctl = new AbortController()
    ctl.abort()
    const err = await publish('/live-media/p/x/cam-1', 't', [], media, false, false, { signal: ctl.signal }).catch((e) => e)
    expect(isCancelled(err)).toBe(true)
    expect(f).not.toHaveBeenCalled()
  })

  it('signalling that succeeds still has to connect in time', async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) => (init?.method === 'DELETE' ? new Response(null) : answer()))
    vi.stubGlobal('fetch', f)
    const p = publish('/live-media/p/x/cam-1', 't', [], media)
    const seen = p.catch((e) => e)
    await vi.advanceTimersByTimeAsync(15_001)
    const err = await seen
    expect((err as LiveError).kind).toBe('timeout')
    // The session MediaMTX made is let go.
    expect(f.mock.calls.some(([, init]) => (init as RequestInit)?.method === 'DELETE')).toBe(true)
  })

  it('comes back once the media connects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer()))
    const p = publish('/live-media/p/x/cam-1', 't', [], media)
    await vi.advanceTimersByTimeAsync(10)
    FakePC.last!.setState('connected')
    const session = await p
    expect(session.pc).toBe(FakePC.last)
  })
})

describe('untilConnected', () => {
  it('fails as a network error when the connection fails', async () => {
    const pc = new FakePC()
    const p = untilConnected(pc as unknown as RTCPeerConnection, 1000).catch((e) => e)
    pc.setState('failed')
    expect(((await p) as LiveError).kind).toBe('network')
  })

  it('stops waiting when called off', async () => {
    const pc = new FakePC()
    const ctl = new AbortController()
    const p = untilConnected(pc as unknown as RTCPeerConnection, 1000, ctl.signal).catch((e) => e)
    ctl.abort()
    expect(isCancelled(await p)).toBe(true)
  })
})
