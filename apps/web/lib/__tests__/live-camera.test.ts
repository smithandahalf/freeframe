import { describe, expect, it, vi } from 'vitest'
import {
  applyProfile,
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
    expect(ok).toBe(true)
    expect(track.applyConstraints).toHaveBeenCalledWith(expect.objectContaining({ height: { ideal: 360 } }))
    expect(sender.setParameters).toHaveBeenCalledWith(
      expect.objectContaining({ encodings: [expect.objectContaining({ rid: 'a', maxBitrate: 400_000, scaleResolutionDownBy: 2 })] }),
    )
  })

  it('waits for the encodings when the sender has none yet', async () => {
    const sender = { getParameters: () => ({ encodings: [] }), setParameters: vi.fn() }
    expect(await applyProfile(sender as unknown as RTCRtpSender, null, CAMERA_PROFILES.high)).toBe(false)
    expect(sender.setParameters).not.toHaveBeenCalled()
  })

  it('a camera refusing a size still gets the encoder limits', async () => {
    const params = { encodings: [{}] } as unknown as RTCRtpSendParameters
    const sender = { getParameters: () => params, setParameters: vi.fn(async () => {}) }
    const track = { applyConstraints: vi.fn(async () => { throw new Error('OverconstrainedError') }), getSettings: () => ({ height: 1080 }) }
    expect(await applyProfile(sender as unknown as RTCRtpSender, track as unknown as MediaStreamTrack, CAMERA_PROFILES.economy)).toBe(true)
    expect(sender.setParameters).toHaveBeenCalled()
  })
})

describe('Auto', () => {
  const calm = { bytes: 50_000, limited: null, lossPct: 0, available: 2_000_000 }
  const tight = { bytes: 10_000, limited: 'bandwidth' as const, lossPct: 0, available: 2_000_000 }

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

describe('reading what my camera sends', () => {
  it('separates video and audio bytes, and reads the limits', () => {
    const r = report([
      { type: 'outbound-rtp', kind: 'video', bytesSent: 5000, qualityLimitationReason: 'bandwidth' },
      { type: 'outbound-rtp', kind: 'audio', bytesSent: 800 },
      { type: 'remote-inbound-rtp', kind: 'video', packetsLost: 5, packetsReceived: 95 },
      { type: 'candidate-pair', nominated: true, state: 'succeeded', availableOutgoingBitrate: 300_000 },
    ])
    const { totals, sample } = readSend(r, { video: 3000, audio: 500 })
    expect(totals).toEqual({ video: 5000, audio: 800 })
    expect(sample).toEqual({ bytes: 2000, limited: 'bandwidth', lossPct: 5, available: 300_000 })
  })

  it('no picture means no video bytes, not an error', () => {
    const { totals, sample } = readSend(report([{ type: 'outbound-rtp', kind: 'audio', bytesSent: 900 }]), {})
    expect(totals.video).toBeUndefined()
    expect(sample.bytes).toBe(0)
  })

  it('finds the video sender even while its track is removed (camera off)', () => {
    const video = { sender: { track: null }, receiver: { track: { kind: 'video' } } }
    const audio = { sender: { track: { kind: 'audio' } }, receiver: { track: { kind: 'audio' } } }
    const pc = { getTransceivers: () => [audio, video] } as unknown as RTCPeerConnection
    expect(videoSender(pc)).toBe(video.sender)
    expect(videoSender({ getTransceivers: () => [audio] } as unknown as RTCPeerConnection)).toBeNull()
  })
})
