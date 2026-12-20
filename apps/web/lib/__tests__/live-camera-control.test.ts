import { describe, expect, it, vi } from 'vitest'
import { CameraController, replaceMic, type CameraDeps } from '../live-camera-control'

class FakeTrack {
  readyState: 'live' | 'ended' = 'live'
  enabled = true
  constructor(public kind: 'video' | 'audio', public id: string) {}
  stop() {
    this.readyState = 'ended'
  }
}

class FakeStream {
  tracks: FakeTrack[] = []
  constructor(...t: FakeTrack[]) {
    this.tracks = t
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video')
  }
  getTracks() {
    return this.tracks
  }
  addTrack(t: FakeTrack) {
    this.tracks.push(t)
  }
  removeTrack(t: FakeTrack) {
    this.tracks = this.tracks.filter((x) => x !== t)
  }
}

/** A camera whose permission/startup takes as long as the test says. */
function rig(opts: { sender?: boolean } = {}) {
  let n = 0
  const pending: { resolve: (t: FakeTrack) => void; reject: (e: unknown) => void; track: FakeTrack }[] = []
  const made: FakeTrack[] = []
  const mic = new FakeTrack('audio', 'mic')
  let stream: FakeStream | null = new FakeStream(mic)
  const sent: (FakeTrack | null)[] = []
  const sender = {
    track: null as FakeTrack | null,
    replaceTrack: vi.fn(async (t: FakeTrack | null) => {
      sender.track = t
      sent.push(t)
    }),
  }
  let hasSender = opts.sender ?? true
  const republish = vi.fn()
  const deps: CameraDeps = {
    stream: () => stream as unknown as MediaStream | null,
    acquire: () =>
      new Promise((resolve, reject) => {
        const track = new FakeTrack('video', `cam${++n}`)
        made.push(track)
        pending.push({ resolve: resolve as unknown as (t: FakeTrack) => void, reject, track })
      }),
    sender: () => (hasSender ? (sender as unknown as RTCRtpSender) : null),
    republish,
    apply: vi.fn(async () => 'applied'),
    watch: vi.fn(),
    onVideo: vi.fn(),
    onError: vi.fn(),
    stopped: new WeakSet(),
  }
  const ctl = new CameraController(deps)
  const grant = async (i = 0) => {
    const p = pending[i]
    p.resolve(p.track)
    await flush()
  }
  const deny = async (i = 0) => {
    pending[i].reject(new Error('NotReadableError'))
    await flush()
  }
  return {
    ctl,
    deps,
    made,
    sent,
    sender,
    mic,
    republish,
    grant,
    deny,
    get stream() {
      return stream!
    },
    leave: () => {
      ctl.cancel()
      stream = null
    },
    rejoin: () => {
      stream = new FakeStream(new FakeTrack('audio', 'mic-again'))
    },
    setSender: (v: boolean) => (hasSender = v),
    pendingCount: () => pending.length,
  }
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
const C = { width: { ideal: 640 } } as MediaTrackConstraints
const liveVideo = (r: ReturnType<typeof rig>) => r.stream.getVideoTracks().filter((t) => t.readyState === 'live')

describe('camera on and off: the latest instruction wins', () => {
  it('on, then off before the camera arrives: it is stopped and never sent', async () => {
    const r = rig()
    r.ctl.set(true, C)
    await flush()
    r.ctl.set(false, C)
    await r.grant(0)
    await r.ctl.idle
    expect(r.made[0].readyState).toBe('ended')
    expect(r.stream.getVideoTracks()).toHaveLength(0)
    expect(r.sent).not.toContain(r.made[0])
    expect(r.republish).not.toHaveBeenCalled()
    expect(r.deps.stopped.has(r.made[0] as unknown as MediaStreamTrack)).toBe(true)
  })

  it('on, off, on quickly: one camera ends up sent, any other is stopped', async () => {
    const r = rig()
    r.ctl.set(true, C)
    await flush()
    r.ctl.set(false, C)
    r.ctl.set(true, C)
    await r.grant(0) // arrived for a stale instruction: stopped, asked again
    expect(r.made[0].readyState).toBe('ended')
    expect(r.pendingCount()).toBe(2)
    await r.grant(1)
    await r.ctl.idle
    expect(liveVideo(r)).toHaveLength(1)
    expect(r.sender.track).toBe(r.made[1])
    expect(r.made.filter((t) => t.readyState === 'live')).toHaveLength(1)
  })

  it('off while being attached: taken out again', async () => {
    const r = rig()
    r.sender.replaceTrack.mockImplementationOnce(async (t) => {
      r.ctl.set(false, C) // the person clicks off mid-attach
      r.sender.track = t
      r.sent.push(t)
    })
    r.ctl.set(true, C)
    await flush()
    await r.grant(0)
    await r.ctl.idle
    await flush()
    await r.ctl.idle
    expect(r.made[0].readyState).toBe('ended')
    expect(r.sender.track).toBeNull()
  })

  it('leaving while the camera is coming: stopped, nothing sent', async () => {
    const r = rig()
    r.ctl.set(true, C)
    await flush()
    const s = r.stream
    r.leave()
    await r.grant(0)
    expect(r.made[0].readyState).toBe('ended')
    expect(s.getVideoTracks()).toHaveLength(0)
    expect(r.sent).toHaveLength(0)
  })

  it('a slow camera from before leaving does not swallow the next visit\'s request', async () => {
    const r = rig()
    r.ctl.set(true, C)
    await flush()
    const old = r.stream
    r.leave()
    r.rejoin()
    r.ctl.set(true, C) // queued: the first activation is still waiting
    await r.grant(0) // the old camera finally arrives
    expect(r.made[0].readyState).toBe('ended')
    expect(old.getVideoTracks()).toHaveLength(0)
    expect(r.pendingCount()).toBe(2) // the new visit's camera was asked for
    await r.grant(1)
    await r.ctl.idle
    expect(liveVideo(r)).toEqual([r.made[1]])
    expect(r.sender.track).toBe(r.made[1])
  })

  it('a camera that fails to start reports it, and a stale failure says nothing', async () => {
    const r = rig()
    r.ctl.set(true, C)
    await flush()
    await r.deny(0)
    await r.ctl.idle
    expect(r.deps.onError).toHaveBeenCalledTimes(1)
    const q = rig()
    q.ctl.set(true, C)
    await flush()
    q.ctl.set(false, C) // turned off while the slow camera was failing
    await q.deny(0)
    await q.ctl.idle
    expect(q.deps.onError).not.toHaveBeenCalled()
  })

  it('a connection that started without a picture is sent again, once, with one', async () => {
    const r = rig({ sender: false })
    r.ctl.set(true, C)
    await flush()
    await r.grant(0)
    await r.ctl.idle
    expect(r.republish).toHaveBeenCalledTimes(1)
    expect(liveVideo(r)).toHaveLength(1)
  })

  it('reconnecting while the camera is off brings no picture back', async () => {
    const r = rig()
    r.ctl.set(true, C)
    await flush()
    await r.grant(0)
    await r.ctl.idle
    r.ctl.set(false, C)
    await r.ctl.idle
    expect(r.made[0].readyState).toBe('ended')
    // The connection is sent again (a network blip): no video sender now.
    r.setSender(false)
    r.ctl.set(false, C) // the room re-states the camera's state
    await r.ctl.idle
    expect(r.pendingCount()).toBe(1)
    expect(r.republish).not.toHaveBeenCalled()
    // Turned on later: sent again with a picture.
    r.ctl.set(true, C)
    await flush()
    await r.grant(1)
    await r.ctl.idle
    expect(r.republish).toHaveBeenCalledTimes(1)
  })

  it('a quality change while the camera is off asks for no camera', async () => {
    const r = rig()
    r.ctl.set(false, { height: { ideal: 720 } })
    r.ctl.set(false, { height: { ideal: 240 } })
    await r.ctl.idle
    expect(r.pendingCount()).toBe(0)
    expect(r.deps.onVideo).not.toHaveBeenCalled()
  })

  it('the microphone is never touched', async () => {
    const r = rig()
    r.ctl.set(true, C)
    await flush()
    await r.grant(0)
    r.ctl.set(false, C)
    await r.ctl.idle
    expect(r.mic.readyState).toBe('live')
    expect(r.stream.getTracks()).toContain(r.mic)
  })
})

describe('a microphone that went away', () => {
  it('is replaced on the same connection, still muted', async () => {
    const stream = new FakeStream()
    const next = new FakeTrack('audio', 'mic2')
    const sender = { replaceTrack: vi.fn(async () => {}) }
    let muted = false
    const got = replaceMic(
      stream as unknown as MediaStream,
      () => stream as unknown as MediaStream,
      async () => {
        muted = true // muted while the new one was being found
        return next as unknown as MediaStreamTrack
      },
      () => sender as unknown as RTCRtpSender,
      () => !muted,
      new WeakSet(),
    )
    expect(await got).toBe(next)
    expect(next.enabled).toBe(false)
    expect(sender.replaceTrack).toHaveBeenCalledWith(next)
    expect(stream.getTracks()).toContain(next)
  })

  it('arriving after leaving, it is stopped', async () => {
    const stream = new FakeStream()
    const next = new FakeTrack('audio', 'mic2')
    const stopped = new WeakSet<MediaStreamTrack>()
    const got = await replaceMic(
      stream as unknown as MediaStream,
      () => null,
      async () => next as unknown as MediaStreamTrack,
      () => null,
      () => true,
      stopped,
    )
    expect(got).toBeNull()
    expect(next.readyState).toBe('ended')
  })
})
