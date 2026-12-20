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

/** What happened to a profile's encoding limits:
 *  applied  the sender took them;
 *  pending  the sender has no encodings yet (not connected): try again
 *           once it is;
 *  refused  the browser rejected them: the capture size still limits the
 *           picture, and trying the same again won't help. */
export type ApplyResult = 'applied' | 'pending' | 'refused'

/**
 * Applies a profile to a video sender and its track: capture size first,
 * then the encoding. Never renegotiates.
 */
export async function applyProfile(
  sender: RTCRtpSender | null | undefined,
  track: MediaStreamTrack | null | undefined,
  p: CameraProfile,
): Promise<ApplyResult> {
  const c = captureConstraints(p)
  if (track && c) {
    try {
      await track.applyConstraints(c)
    } catch {
      // Some cameras refuse a size; the encoder scales instead.
    }
  }
  if (!sender) return 'pending'
  let params: RTCRtpSendParameters
  try {
    params = sender.getParameters()
  } catch {
    return 'refused'
  }
  // Before the connection is up some browsers list no encodings yet.
  if (!params.encodings || params.encodings.length === 0) return 'pending'
  const enc = encodingFor(p, track?.getSettings?.())
  params.encodings = params.encodings.map((e) => ({ ...e, ...enc }))
  try {
    await sender.setParameters(params)
    return 'applied'
  } catch {
    return 'refused'
  }
}

/**
 * Remembers which profiles a sender refused, so they aren't tried on it
 * again and again (a new sender, after reconnecting, gets a fresh try).
 */
export class ProfileApplier {
  private refused = new WeakMap<RTCRtpSender, Set<CameraProfileId>>()
  /** The last result per sender, for Room Health. */
  readonly last = new WeakMap<RTCRtpSender, { profile: CameraProfileId; result: ApplyResult }>()

  constructor(private apply: typeof applyProfile = applyProfile) {}

  async run(sender: RTCRtpSender | null | undefined, track: MediaStreamTrack | null | undefined, p: CameraProfile): Promise<ApplyResult> {
    if (sender && this.refused.get(sender)?.has(p.id)) {
      // Still set the capture size, which is what limits the picture.
      const c = captureConstraints(p)
      if (track && c) await track.applyConstraints(c).catch(() => {})
      return 'refused'
    }
    const result = await this.apply(sender, track, p)
    if (sender) {
      this.last.set(sender, { profile: p.id, result })
      if (result === 'refused') {
        const set = this.refused.get(sender) ?? new Set()
        set.add(p.id)
        this.refused.set(sender, set)
      }
    }
    return result
  }
}

/** My camera, asked for versus going out: for Room Health. */
export interface SendHealth {
  profile: CameraProfileId
  requested: { bitrate: number; height: number; fps: number } | null
  actual: { bitrate: number | null; width: number | null; height: number | null; fps: number | null }
  /** Whether the encoder took the profile's limits (ApplyResult). */
  limits: ApplyResult
  limited: SendSample['limited']
  lossPct: number | null
}

/** One second of my camera's sending, from its outbound stats. */
export interface SendSample {
  /** Bytes the camera's video sent since the last sample. */
  bytes: number
  /** Why the browser says the encoder is held back: the network, the CPU,
   *  something else, or explicitly nothing ('none'); null when it doesn't
   *  say (not every browser reports it). */
  limited: 'bandwidth' | 'cpu' | 'other' | 'none' | null
  /**
   * Loss the receiving side reported in a *new* RTCP report since the last
   * sample, 0–100; null when there's no new report or the figures to work
   * it out are missing (never guessed as 0 or 100).
   */
  lossPct: number | null
  /** The browser's estimate of what the connection can carry, bps. */
  available: number | null
  /** What's actually going out, for Room Health. */
  sentBitrate: number | null
  frameWidth: number | null
  frameHeight: number | null
  framesPerSecond: number | null
}

/** Counters kept between samples. */
export interface SendTotals {
  video?: number
  audio?: number
  /** Identifies the last RTCP receiver report seen. */
  report?: string
  /** That report's cumulative packetsLost, and how many packets had been
   *  sent when it was first seen: the baseline the next report is measured
   *  against. Both move only when a new report arrives. */
  lost?: number
  reportSent?: number
  at?: number
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Reads the outbound video and audio from a sender connection's stats. */
export function readSend(report: RTCStatsReport, prev: SendTotals, now = Date.now()): { totals: SendTotals; sample: SendSample } {
  let video: number | undefined
  let audio: number | undefined
  let packetsSent: number | undefined
  let limited: SendSample['limited'] = null
  let available: number | null = null
  let frameWidth: number | null = null
  let frameHeight: number | null = null
  let framesPerSecond: number | null = null
  let rr: Record<string, unknown> | null = null
  report.forEach((s) => {
    if (s.type === 'outbound-rtp' && s.kind === 'video') {
      video = (video ?? 0) + (s.bytesSent ?? 0)
      if (num(s.packetsSent) !== null) packetsSent = (packetsSent ?? 0) + s.packetsSent
      const why = s.qualityLimitationReason
      if (why === 'bandwidth' || why === 'cpu' || why === 'other') limited = why
      else if (why === 'none' && limited === null) limited = 'none'
      frameWidth = num(s.frameWidth) ?? frameWidth
      frameHeight = num(s.frameHeight) ?? frameHeight
      framesPerSecond = num(s.framesPerSecond) ?? framesPerSecond
    } else if (s.type === 'outbound-rtp' && s.kind === 'audio') {
      audio = (audio ?? 0) + (s.bytesSent ?? 0)
    } else if (s.type === 'remote-inbound-rtp' && s.kind === 'video') {
      rr = s
    } else if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') {
      available = num(s.availableOutgoingBitrate) ?? available
    }
  })

  // Loss: only from a receiver report that's new since the last sample.
  // fractionLost is that report's own interval loss; failing that, the
  // change in cumulative packetsLost against the packets sent meanwhile.
  let lossPct: number | null = null
  let reportKey = prev.report
  let lost = prev.lost
  let reportSent = prev.reportSent
  const r = rr as Record<string, unknown> | null
  if (r) {
    const key = String(r.roundTripTimeMeasurements ?? r.reportsReceived ?? r.timestamp ?? '')
    const fresh = key !== '' && key !== prev.report
    const cumulative = num(r.packetsLost)
    const fraction = num(r.fractionLost)
    if (fresh) {
      if (fraction !== null && fraction >= 0 && fraction <= 1) {
        lossPct = fraction * 100
      } else if (cumulative !== null && prev.lost !== undefined && packetsSent !== undefined && prev.reportSent !== undefined) {
        // Lost between the two reports, out of what was sent between them
        // (packetsSent already counts the packets that were then lost).
        const dLost = cumulative - prev.lost
        const dSent = packetsSent - prev.reportSent
        // A counter that went back (a reset) or nothing sent: no figure.
        if (dLost >= 0 && dSent > 0) lossPct = Math.min(100, (100 * dLost) / dSent)
      }
      reportKey = key
      lost = cumulative ?? undefined
      reportSent = packetsSent
    }
  }

  const bytes = video !== undefined && prev.video !== undefined && video >= prev.video ? video - prev.video : 0
  const dt = prev.at !== undefined ? (now - prev.at) / 1000 : 0
  return {
    totals: { video, audio, report: reportKey, lost, reportSent, at: now },
    sample: {
      bytes,
      limited,
      lossPct,
      available,
      sentBitrate: dt > 0 && prev.video !== undefined ? Math.round((bytes * 8) / dt) : null,
      frameWidth,
      frameHeight,
      framesPerSecond,
    },
  }
}

/**
 * Whether my connection has shown room for a camera level that sends up to
 * `nextBitrate` (Auto stepping up). Positive evidence only:
 *  - the browser's estimate of what the connection can carry is at least
 *    1.5x that; or, where the browser gives no estimate (some don't),
 *  - the encoder is explicitly held back by nothing, and a fresh receiver
 *    report shows under 1% loss.
 * Anything less (no estimate and no explicit "none", or loss unknown) is no.
 */
export function roomForUp(s: SendSample, nextBitrate: number): boolean {
  if (s.available !== null) return s.available >= nextBitrate * 1.5
  return s.limited === 'none' && s.lossPct !== null && s.lossPct < 1
}

/** This second, is my camera's sending strained? (Auto, lib/live-auto.) */
export function sendStrained(s: SendSample, p: CameraProfile): boolean {
  const target = p.video?.maxBitrate ?? 0
  return s.limited === 'bandwidth' || (s.lossPct !== null && s.lossPct > 5) || (s.available !== null && target > 0 && s.available < target * 0.6)
}

/**
 * Auto: whether my camera should step down a notch. Strained seconds are
 * counted up and calm ones down; four in a row's worth steps down. The
 * window is reset after each step so one bad patch costs one step.
 */
export function strainStep(strain: number, s: SendSample, p: CameraProfile): { strain: number; stepDown: boolean } {
  const target = p.video?.maxBitrate ?? 0
  const strained =
    s.limited === 'bandwidth' || (s.lossPct !== null && s.lossPct > 5) || (s.available !== null && target > 0 && s.available < target * 0.6)
  const next = strained ? strain + 1 : Math.max(0, strain - 1)
  if (next >= 4) return { strain: 0, stepDown: true }
  return { strain: next, stepDown: false }
}

export function nextDown(id: CameraProfileId): CameraProfileId | null {
  const i = AUTO_LADDER.indexOf(id)
  return i >= 0 && i < AUTO_LADDER.length - 1 ? AUTO_LADDER[i + 1] : null
}

const KEY = 'ff:live-camera-profile'
/** What the person picks for their camera's quality. Audio only isn't a
 *  quality: it's the camera being off (or joining with the microphone). */
export type CameraChoice = Exclude<CameraProfileId, 'audio'> | 'auto'

export function savedChoice(): CameraChoice {
  try {
    const v = localStorage.getItem(KEY)
    // "audio", remembered by an earlier version, is the camera being off,
    // not a quality: Auto.
    if (v === 'auto' || v === 'high' || v === 'standard' || v === 'economy') return v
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
