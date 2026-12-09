import { describe, expect, it } from 'vitest'
import { preferStereoOpus } from '@/lib/live'

// Chrome offers Opus without stereo=1 and then plays a stereo stream (OBS
// sends one) in mono; the program feed's offer asks for stereo.
const OFFER = [
  'v=0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 63',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=rtpmap:63 red/48000/2',
  'a=fmtp:63 111/111',
  '',
].join('\r\n')

describe('preferStereoOpus', () => {
  it('adds stereo to the Opus format line only', () => {
    const out = preferStereoOpus(OFFER)
    expect(out).toContain('a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1\r\n')
    expect(out).toContain('a=fmtp:63 111/111\r\n')
  })

  it('leaves an offer that already asks for stereo alone', () => {
    const once = preferStereoOpus(OFFER)
    expect(preferStereoOpus(once)).toBe(once)
  })

  it('leaves an offer without Opus alone', () => {
    const noOpus = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 VP8/90000\r\n'
    expect(preferStereoOpus(noOpus)).toBe(noOpus)
  })
})
