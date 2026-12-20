/**
 * Webcam sending profiles for the Live Room (fork).
 *
 * The NAS sends every camera to every other person, so each camera's
 * bitrate is paid once per viewer out of the home upload. Profiles cap what
 * a camera sends. Switching between them changes the sender's encoding
 * parameters and the capture size of the same track: no new connection,
 * no new permission prompt, and the microphone, which has its own sender,
 * is never touched.
 */

export type CameraProfileId = 'high' | 'standard' | 'economy' | 'audio'

export interface CameraProfile {
  id: CameraProfileId
  label: string
  /** Shown under the label: what it costs each viewer. */
  hint: string
  /** null: no picture at all (audio only). */
  video: { width: number; height: number; fps: number; maxBitrate: number } | null
}

export const CAMERA_PROFILES: Record<CameraProfileId, CameraProfile> = {
  high: { id: 'high', label: 'High', hint: '720p · up to 1.5 Mbps per viewer', video: { width: 1280, height: 720, fps: 30, maxBitrate: 1_500_000 } },
  standard: { id: 'standard', label: 'Standard', hint: '360p · about 0.4 Mbps per viewer', video: { width: 640, height: 360, fps: 20, maxBitrate: 400_000 } },
  economy: { id: 'economy', label: 'Economy', hint: '240p · about 0.15 Mbps per viewer', video: { width: 426, height: 240, fps: 15, maxBitrate: 150_000 } },
  audio: { id: 'audio', label: 'Audio only', hint: 'No picture; voice only', video: null },
}

export const DEFAULT_PROFILE: CameraProfileId = 'standard'

/** Steps Auto takes down when the upload can't keep up (never to audio
 *  only: dropping the picture is the person's call). */
export const AUTO_LADDER: CameraProfileId[] = ['standard', 'economy']

/** What to ask the camera for, for a profile with a picture. */
export function captureConstraints(p: CameraProfile): MediaTrackConstraints | false {
  if (!p.video) return false
  return {
    width: { ideal: p.video.width },
    height: { ideal: p.video.height },
    frameRate: { ideal: p.video.fps, max: p.video.fps },
  }
}

/**
 * The sender encoding for a profile, given the size the camera is actually
 * capturing (it may not honour the ideal): scaled down to the profile's
 * height, never up.
 */
export function encodingFor(
  p: CameraProfile,
  captured: { height?: number } | undefined,
): Pick<RTCRtpEncodingParameters, 'maxBitrate' | 'maxFramerate' | 'scaleResolutionDownBy' | 'active'> {
  if (!p.video) return { active: false }
  const h = captured?.height
  const scale = h && h > p.video.height ? h / p.video.height : 1
  return {
    active: true,
    maxBitrate: p.video.maxBitrate,
    maxFramerate: p.video.fps,
    scaleResolutionDownBy: Math.round(scale * 100) / 100,
  }
}

/**
 * Applies a profile to a video sender and its track: capture size first,
 * then the encoding. Never renegotiates. Resolves false if the browser
 * refused the encoding change (the capture change still caps it).
 */
export async function applyProfile(
  sender: RTCRtpSender | null | undefined,
  track: MediaStreamTrack | null | undefined,
  p: CameraProfile,
): Promise<boolean> {
  const c = captureConstraints(p)
  if (track && c) {
    try {
      await track.applyConstraints(c)
    } catch {
      // Some cameras refuse a size; the encoder scales instead.
    }
  }
  if (!sender) return false
  try {
    const params = sender.getParameters()
    // Before the connection is up some browsers list no encodings yet;
    // the next call (once connected) fills them.
    if (!params.encodings || params.encodings.length === 0) return false
    const enc = encodingFor(p, track?.getSettings?.())
    params.encodings = params.encodings.map((e) => ({ ...e, ...enc }))
    await sender.setParameters(params)
    return true
  } catch {
    return false
  }
}

/** One second of my camera's sending, from its outbound stats. */
export interface SendSample {
  /** Bytes the camera's video sent since the last sample. */
  bytes: number
  /** The browser says the encoder is held back by the network or CPU. */
  limited: 'bandwidth' | 'cpu' | null
  /** What the receiving side reports lost (RTCP), 0–100. */
  lossPct: number
  /** The browser's estimate of what the connection can carry, bps. */
  available: number | null
}

/** Reads the outbound video and audio from a sender connection's stats. */
export function readSend(report: RTCStatsReport, prev: { video?: number; audio?: number }) {
  let video: number | undefined
  let audio: number | undefined
  let limited: SendSample['limited'] = null
  let lost = 0
  let got = 0
  let available: number | null = null
  report.forEach((s) => {
    if (s.type === 'outbound-rtp' && s.kind === 'video') {
      video = (video ?? 0) + (s.bytesSent ?? 0)
      if (s.qualityLimitationReason === 'bandwidth' || s.qualityLimitationReason === 'cpu') limited = s.qualityLimitationReason
    } else if (s.type === 'outbound-rtp' && s.kind === 'audio') {
      audio = (audio ?? 0) + (s.bytesSent ?? 0)
    } else if (s.type === 'remote-inbound-rtp' && s.kind === 'video') {
      lost += Math.max(0, s.packetsLost ?? 0)
      got += Math.max(0, s.packetsReceived ?? 0)
    } else if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') {
      if (typeof s.availableOutgoingBitrate === 'number') available = s.availableOutgoingBitrate
    }
  })
  return {
    totals: { video, audio },
    sample: {
      bytes: video !== undefined && prev.video !== undefined ? Math.max(0, video - prev.video) : 0,
      limited,
      lossPct: got + lost > 0 ? (100 * lost) / (got + lost) : 0,
      available,
    } as SendSample,
  }
}

/**
 * Auto: whether my camera should step down a notch. Strained seconds are
 * counted up and calm ones down; four in a row's worth steps down. The
 * window is reset after each step so one bad patch costs one step.
 */
export function strainStep(strain: number, s: SendSample, p: CameraProfile): { strain: number; stepDown: boolean } {
  const target = p.video?.maxBitrate ?? 0
  const strained =
    s.limited === 'bandwidth' || s.lossPct > 5 || (s.available !== null && target > 0 && s.available < target * 0.6)
  const next = strained ? strain + 1 : Math.max(0, strain - 1)
  if (next >= 4) return { strain: 0, stepDown: true }
  return { strain: next, stepDown: false }
}

export function nextDown(id: CameraProfileId): CameraProfileId | null {
  const i = AUTO_LADDER.indexOf(id)
  return i >= 0 && i < AUTO_LADDER.length - 1 ? AUTO_LADDER[i + 1] : null
}

const KEY = 'ff:live-camera-profile'
export type CameraChoice = CameraProfileId | 'auto'

export function savedChoice(): CameraChoice {
  try {
    const v = localStorage.getItem(KEY)
    if (v === 'auto' || (v && v in CAMERA_PROFILES)) return v as CameraChoice
  } catch {
    // Storage blocked: the default.
  }
  return 'auto'
}

export function saveChoice(c: CameraChoice) {
  try {
    localStorage.setItem(KEY, c)
  } catch {
    // Not remembered; still applied.
  }
}

/** The video sender of a connection, if it has one. */
export function videoSender(pc: RTCPeerConnection | null | undefined): RTCRtpSender | null {
  if (!pc) return null
  for (const t of pc.getTransceivers()) {
    if (t.sender && (t.sender.track?.kind === 'video' || t.receiver?.track?.kind === 'video')) return t.sender
  }
  return null
}
