import { describe, expect, it, vi } from 'vitest'
import {
  applyProfile,
  ProfileApplier,
  roomForUp,
  CAMERA_PROFILES,
  captureConstraints,
  encodingFor,
  nextDown,
  readSend,
  strainStep,
  videoSender,
} from '../live-camera'

const report = (entries: Record<string, unknown>[]) => new Map(entries.map((e, i) => [String(i), e])) as unknown as RTCStatsReport

describe('camera profiles', () => {
  it('audio only asks for no camera and sends no picture', () => {
    expect(captureConstraints(CAMERA_PROFILES.audio)).toBe(false)
    expect(encodingFor(CAMERA_PROFILES.audio, { height: 720 })).toEqual({ active: false })
  })

  it('scales a bigger capture down to the profile, never up', () => {
    expect(encodingFor(CAMERA_PROFILES.standard, { height: 720 })).toMatchObject({
      maxBitrate: 400_000,
      maxFramerate: 20,
      scaleResolutionDownBy: 2,
    })
    expect(encodingFor(CAMERA_PROFILES.high, { height: 480 }).scaleResolutionDownBy).toBe(1)
    expect(encodingFor(CAMERA_PROFILES.economy, undefined).scaleResolutionDownBy).toBe(1)
  })

  it('applies capture size and encoding to the same sender, without renegotiating', async () => {
    const params = { encodings: [{ rid: 'a' }], transactionId: 't' } as unknown as RTCRtpSendParameters
    const sender = { getParameters: vi.fn(() => params), setParameters: vi.fn(async () => {}) }
    const track = { applyConstraints: vi.fn(async () => {}), getSettings: () => ({ height: 720 }) }
    const ok = await applyProfile(sender as unknown as RTCRtpSender, track as unknown as MediaStreamTrack, CAMERA_PROFILES.standard)
    expect(ok).toBe('applied')
    expect(track.applyConstraints).toHaveBeenCalledWith(expect.objectContaining({ height: { ideal: 360 } }))
    expect(sender.setParameters).toHaveBeenCalledWith(
      expect.objectContaining({ encodings: [expect.objectContaining({ rid: 'a', maxBitrate: 400_000, scaleResolutionDownBy: 2 })] }),
    )
  })

  it('waits for the encodings when the sender has none yet', async () => {
    const sender = { getParameters: () => ({ encodings: [] }), setParameters: vi.fn() }
    expect(await applyProfile(sender as unknown as RTCRtpSender, null, CAMERA_PROFILES.high)).toBe('pending')
    expect(sender.setParameters).not.toHaveBeenCalled()
  })

  it('a camera refusing a size still gets the encoder limits', async () => {
    const params = { encodings: [{}] } as unknown as RTCRtpSendParameters
    const sender = { getParameters: () => params, setParameters: vi.fn(async () => {}) }
    const track = { applyConstraints: vi.fn(async () => { throw new Error('OverconstrainedError') }), getSettings: () => ({ height: 1080 }) }
    expect(await applyProfile(sender as unknown as RTCRtpSender, track as unknown as MediaStreamTrack, CAMERA_PROFILES.economy)).toBe('applied')
    expect(sender.setParameters).toHaveBeenCalled()
  })
})

describe('Auto', () => {
  const base = { sentBitrate: null, frameWidth: null, frameHeight: null, framesPerSecond: null }
  const calm = { ...base, bytes: 50_000, limited: null, lossPct: 0, available: 2_000_000 }
  const tight = { ...base, bytes: 10_000, limited: 'bandwidth' as const, lossPct: 0, available: 2_000_000 }

  it('steps down after sustained strain, not one bad second', () => {
    let strain = 0
    let stepped = false
    for (const s of [tight, calm, tight, tight, tight, tight]) {
      const r = strainStep(strain, s, CAMERA_PROFILES.standard)
      strain = r.strain
      stepped = stepped || r.stepDown
    }
    expect(stepped).toBe(true)
    expect(strainStep(0, tight, CAMERA_PROFILES.standard).stepDown).toBe(false)
  })

  it('counts loss and a too-small estimate as strain', () => {
    expect(strainStep(3, { ...calm, lossPct: 8 }, CAMERA_PROFILES.standard).stepDown).toBe(true)
    expect(strainStep(3, { ...calm, available: 200_000 }, CAMERA_PROFILES.standard).stepDown).toBe(true)
    expect(strainStep(3, calm, CAMERA_PROFILES.standard)).toEqual({ strain: 2, stepDown: false })
  })

  it('goes down to Economy and never to audio only', () => {
    expect(nextDown('standard')).toBe('economy')
    expect(nextDown('economy')).toBeNull()
    expect(nextDown('high')).toBeNull()
  })
})

describe('rejected encoding changes', () => {
  it('reports a refusal and does not keep retrying it on the same sender', async () => {
    const params = { encodings: [{}] } as unknown as RTCRtpSendParameters
    const sender = { getParameters: () => params, setParameters: vi.fn(async () => { throw new Error('InvalidModificationError') }) }
    const track = { applyConstraints: vi.fn(async () => {}), getSettings: () => ({ height: 720 }) }
    const a = new ProfileApplier()
    const s = sender as unknown as RTCRtpSender
    const t = track as unknown as MediaStreamTrack
    expect(await a.run(s, t, CAMERA_PROFILES.standard)).toBe('refused')
    expect(await a.run(s, t, CAMERA_PROFILES.standard)).toBe('refused')
    expect(sender.setParameters).toHaveBeenCalledTimes(1)
    // The capture size, which still limits the picture, is set each time.
    expect(track.applyConstraints).toHaveBeenCalledTimes(2)
    expect(a.last.get(s)).toEqual({ profile: 'standard', result: 'refused' })
    // Another profile is a new try.
    await a.run(s, t, CAMERA_PROFILES.economy)
    expect(sender.setParameters).toHaveBeenCalledTimes(2)
  })

  it('a sender without encodings yet is pending, and is tried again later', async () => {
    let encodings: unknown[] = []
    const sender = { getParameters: () => ({ encodings }), setParameters: vi.fn(async () => {}) }
    const a = new ProfileApplier()
    const s = sender as unknown as RTCRtpSender
    expect(await a.run(s, null, CAMERA_PROFILES.high)).toBe('pending')
    encodings = [{}]
    expect(await a.run(s, null, CAMERA_PROFILES.high)).toBe('applied')
  })
})

describe('reading what my camera sends', () => {
  it('separates video and audio bytes, and reads the limits', () => {
    const r = report([
      { type: 'outbound-rtp', kind: 'video', bytesSent: 5000, packetsSent: 100, qualityLimitationReason: 'bandwidth', frameHeight: 360, frameWidth: 640, framesPerSecond: 20 },
      { type: 'outbound-rtp', kind: 'audio', bytesSent: 800 },
      { type: 'remote-inbound-rtp', kind: 'video', fractionLost: 0.05, roundTripTimeMeasurements: 3 },
      { type: 'candidate-pair', nominated: true, state: 'succeeded', availableOutgoingBitrate: 300_000 },
    ])
    const { totals, sample } = readSend(r, { video: 3000, audio: 500, report: '2', at: 0 }, 1000)
    expect(totals).toMatchObject({ video: 5000, audio: 800, report: '3' })
    expect(sample).toEqual({
      bytes: 2000,
      limited: 'bandwidth',
      lossPct: 5,
      available: 300_000,
      sentBitrate: 16_000,
      frameWidth: 640,
      frameHeight: 360,
      framesPerSecond: 20,
    })
  })

  it('no picture means no video bytes, not an error', () => {
    const { totals, sample } = readSend(report([{ type: 'outbound-rtp', kind: 'audio', bytesSent: 900 }]), {})
    expect(totals.video).toBeUndefined()
    expect(sample.bytes).toBe(0)
    expect(sample.lossPct).toBeNull()
  })

  it('packetsLost without packetsReceived or a baseline is unavailable, not 100%', () => {
    const r = report([
      { type: 'outbound-rtp', kind: 'video', bytesSent: 10 },
      { type: 'remote-inbound-rtp', kind: 'video', packetsLost: 7, roundTripTimeMeasurements: 1 },
    ])
    expect(readSend(r, {}).sample.lossPct).toBeNull()
  })

  it('the same report read twice counts once', () => {
    const rr = { type: 'remote-inbound-rtp', kind: 'video', fractionLost: 0.2, roundTripTimeMeasurements: 9 }
    const first = readSend(report([{ type: 'outbound-rtp', kind: 'video', bytesSent: 10 }, rr]), {})
    expect(first.sample.lossPct).toBe(20)
    const again = readSend(report([{ type: 'outbound-rtp', kind: 'video', bytesSent: 20 }, rr]), first.totals)
    expect(again.sample.lossPct).toBeNull()
  })

  it('works loss out from cumulative counters over the interval when there is no fraction', () => {
    const at = (sent: number, lost: number, n: number) =>
      report([
        { type: 'outbound-rtp', kind: 'video', bytesSent: sent * 1000, packetsSent: sent },
        { type: 'remote-inbound-rtp', kind: 'video', packetsLost: lost, roundTripTimeMeasurements: n },
      ])
    const a = readSend(at(1000, 500, 1), {}) // lots lost long ago
    const b = readSend(at(1100, 505, 2), a.totals) // 5 of the last 100 sent
    expect(b.sample.lossPct).toBeCloseTo(5, 5)
  })

  it('measures against the packets sent when the last report arrived, not the last sample', () => {
    // sent/report/lost: 100/1/0, 200/1/0 (same report again), 300/2/8.
    const at = (sent: number, n: number, lost: number) =>
      report([
        { type: 'outbound-rtp', kind: 'video', bytesSent: sent * 1000, packetsSent: sent },
        { type: 'remote-inbound-rtp', kind: 'video', packetsLost: lost, roundTripTimeMeasurements: n },
      ])
    const a = readSend(at(100, 1, 0), {})
    const b = readSend(at(200, 1, 0), a.totals)
    expect(b.sample.lossPct).toBeNull()
    const c = readSend(at(300, 2, 8), b.totals)
    expect(c.sample.lossPct).toBeCloseTo(4, 5) // 8 of the 200 sent since report 1
  })

  it('a counter that went back is no figure, not negative loss', () => {
    const at = (sent: number, lost: number, n: number) =>
      report([
        { type: 'outbound-rtp', kind: 'video', bytesSent: sent, packetsSent: sent },
        { type: 'remote-inbound-rtp', kind: 'video', packetsLost: lost, roundTripTimeMeasurements: n },
      ])
    const a = readSend(at(1000, 50, 1), {})
    expect(readSend(at(1100, 2, 2), a.totals).sample.lossPct).toBeNull()
  })

  it('unknown loss is not strain', () => {
    const s = { bytes: 1, limited: null, lossPct: null, available: null, sentBitrate: null, frameWidth: null, frameHeight: null, framesPerSecond: null }
    expect(strainStep(3, s, CAMERA_PROFILES.standard)).toEqual({ strain: 2, stepDown: false })
  })

  it('finds the video sender even while its track is removed (camera off)', () => {
    const video = { sender: { track: null }, receiver: { track: { kind: 'video' } } }
    const audio = { sender: { track: { kind: 'audio' } }, receiver: { track: { kind: 'audio' } } }
    const pc = { getTransceivers: () => [audio, video] } as unknown as RTCPeerConnection
    expect(videoSender(pc)).toBe(video.sender)
    expect(videoSender({ getTransceivers: () => [audio] } as unknown as RTCPeerConnection)).toBeNull()
  })
})

describe('room to step my camera up', () => {
  const base = { bytes: 1, sentBitrate: null, frameWidth: null, frameHeight: null, framesPerSecond: null }
  it('needs the browser estimate to clear 1.5x the next level', () => {
    expect(roomForUp({ ...base, limited: null, lossPct: null, available: 700_000 }, 400_000)).toBe(true)
    expect(roomForUp({ ...base, limited: 'none', lossPct: 0, available: 500_000 }, 400_000)).toBe(false)
  })
  it('without an estimate: only an explicit "held back by nothing" with low, known loss', () => {
    expect(roomForUp({ ...base, limited: 'none', lossPct: 0.2, available: null }, 400_000)).toBe(true)
    expect(roomForUp({ ...base, limited: null, lossPct: 0, available: null }, 400_000)).toBe(false) // not reported
    expect(roomForUp({ ...base, limited: 'none', lossPct: null, available: null }, 400_000)).toBe(false) // loss unknown
    expect(roomForUp({ ...base, limited: 'none', lossPct: 2, available: null }, 400_000)).toBe(false)
    expect(roomForUp({ ...base, limited: 'cpu', lossPct: 0, available: null }, 400_000)).toBe(false)
  })
  it('reads an explicit "none" from the stats', () => {
    const r = report([{ type: 'outbound-rtp', kind: 'video', bytesSent: 10, qualityLimitationReason: 'none' }])
    expect(readSend(r, {}).sample.limited).toBe('none')
    const q = report([{ type: 'outbound-rtp', kind: 'video', bytesSent: 10 }])
    expect(readSend(q, {}).sample.limited).toBeNull()
  })
})
