/**
 * Live Room (fork): the WHIP/WHEP side of WebRTC, by hand.
 *
 * MediaMTX speaks both: a browser POSTs an SDP offer to `<path>/whip` to send
 * or to `<path>/whep` to watch, with the room token as a Bearer header, and
 * gets the answer back. Candidates are gathered before the offer is sent (no
 * trickle), which costs a second or so of setup and saves a PATCH round.
 * Closing sends DELETE to the session URL MediaMTX returned.
 */

export interface LiveStream {
  path: string
  kind: 'program' | 'cam'
  user_id: string | null
  name: string
}

/** Someone in the room, camera or not (the presence poll). */
export interface LivePerson {
  id: string
  name: string
  guest: boolean
  cam: 'off' | 'connecting' | 'live' | 'failed'
  watch: 'connecting' | 'live' | 'failed' | 'waiting' | 'off'
  /** What a project member has set for this person's program feed (fork):
   *  a fixed quality, and/or relaying through Cloudflare. Absent: their choice. */
  set?: FeedSet | null
}

export type FeedQuality = 'hd' | 'lite' | 'cell'
export interface FeedSet {
  quality?: FeedQuality | null
  relay?: boolean
}

/** What a browser reports about itself with each presence poll. */
export interface SelfState {
  cam: LivePerson['cam']
  watch: LivePerson['watch']
}

export interface LiveRoom {
  token: string
  base: string
  my_cam: string
  ice_servers: RTCIceServer[]
  can_manage: boolean
  streams: LiveStream[]
  /** Guests only: shown as the title, since they cannot read the project. */
  project_name?: string
}

/** A guest's token also goes in the URL, where MediaMTX's session list shows
 * it, so revoking guest links can drop guests who are already watching. */
function sessionUrl(path: string, verb: 'whip' | 'whep', token: string, inQuery: boolean): string {
  const url = `${window.location.origin}${path}/${verb}`
  return inQuery ? `${url}?token=${encodeURIComponent(token)}` : url
}

export interface LiveSession {
  pc: RTCPeerConnection
  close: () => void
  /** Watching only: change the playout buffer without reconnecting. */
  setBuffer?: (ms: number) => void
}

export interface WatchOptions {
  /** Playout buffer in ms, the same for picture and sound so they stay in
   * sync. More rides out network hiccups (smoother), less is closer to live.
   * 0 leaves it to the browser, which keeps it as small as it can. */
  bufferMs?: number
  /** Ask for stereo sound (the program feed). */
  stereo?: boolean
  /** Only through a relay (TURN), never directly: for a viewer whose network
   *  keeps dropping the direct path. */
  relay?: boolean
}

type BufferedReceiver = RTCRtpReceiver & { jitterBufferTarget?: number | null }

/** Chrome and Edge honour this; other browsers ignore it. */
function setBuffer(receivers: RTCRtpReceiver[], ms: number) {
  for (const r of receivers as BufferedReceiver[]) {
    if ('jitterBufferTarget' in r) {
      try {
        r.jitterBufferTarget = ms > 0 ? ms : null
      } catch {
        // Out of range for this browser: keep its default.
      }
    }
  }
}

/** The path has no publisher right now (OBS stopped, or a camera left).
 * Not a network problem: the request got through and the server said so. */
export class OffAirError extends Error {
  constructor() {
    super('Nothing is on air there')
    this.name = 'OffAirError'
  }
}

function waitForCandidates(pc: RTCPeerConnection, ms = 2500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', onChange)
      clearTimeout(timer)
      resolve()
    }
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') done()
    }
    const timer = setTimeout(done, ms)
    pc.addEventListener('icegatheringstatechange', onChange)
  })
}

/** Ask for Opus in stereo. Chrome offers Opus without `stereo=1`, and then
 * decodes a stereo stream (OBS sends one) down to mono. */
export function preferStereoOpus(sdp: string): string {
  const pt = /a=rtpmap:(\d+) opus\/48000\/2/i.exec(sdp)?.[1]
  if (!pt) return sdp
  return sdp.replace(new RegExp(`(a=fmtp:${pt} [^\r\n]*)`), (line) =>
    /stereo=1/.test(line) ? line : `${line};stereo=1;sprop-stereo=1`,
  )
}

async function negotiate(
  pc: RTCPeerConnection,
  url: string,
  token: string,
  stereo = false,
): Promise<string | null> {
  const offer = await pc.createOffer()
  if (stereo && offer.sdp) offer.sdp = preferStereoOpus(offer.sdp)
  await pc.setLocalDescription(offer)
  await waitForCandidates(pc)
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/sdp', Authorization: `Bearer ${token}` },
    body: pc.localDescription?.sdp ?? offer.sdp,
  })
  if (res.status === 401) throw new Error('Not allowed in this room')
  if (res.status === 404) throw new OffAirError()
  if (!res.ok) {
    // Cloudflare marks responses it blocked or challenged; anything else came
    // from Traefik or MediaMTX.
    const cf = res.headers.get('cf-mitigated')
    throw new Error(cf ? `Cloudflare ${cf} (${res.status})` : `Live server answered ${res.status}`)
  }
  const answer = await res.text()
  await pc.setRemoteDescription({ type: 'answer', sdp: answer })
  const location = res.headers.get('Location')
  return location ? new URL(location, url).toString() : null
}

function closer(pc: RTCPeerConnection, session: string | null, token: string) {
  let closed = false
  return () => {
    if (closed) return
    closed = true
    pc.close()
    if (session) {
      // Best effort: MediaMTX also drops the session when the media stops.
      fetch(session, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, keepalive: true }).catch(
        () => {},
      )
    }
  }
}

/** Watch `path`; `onStream` gets the incoming MediaStream. */
export async function watch(
  path: string,
  token: string,
  iceServers: RTCIceServer[],
  onStream: (stream: MediaStream) => void,
  tokenInQuery = false,
  options: WatchOptions = {},
): Promise<LiveSession> {
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: options.relay ? 'relay' : 'all' })
  const receivers = [
    pc.addTransceiver('video', { direction: 'recvonly' }).receiver,
    pc.addTransceiver('audio', { direction: 'recvonly' }).receiver,
  ]
  setBuffer(receivers, options.bufferMs ?? 0)
  const stream = new MediaStream()
  pc.addEventListener('track', (e) => {
    stream.addTrack(e.track)
    onStream(stream)
  })
  try {
    const session = await negotiate(pc, sessionUrl(path, 'whep', token, tokenInQuery), token, options.stereo)
    return {
      pc,
      close: closer(pc, session, token),
      setBuffer: (ms: number) => setBuffer(receivers, ms),
    }
  } catch (err) {
    pc.close()
    throw err
  }
}

/** Send `media` (a camera and microphone) to `path`. */
export async function publish(
  path: string,
  token: string,
  iceServers: RTCIceServer[],
  media: MediaStream,
  tokenInQuery = false,
  relay = false,
): Promise<LiveSession> {
  // relay: only through the TURN relay (a project member set it, Feeds).
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: relay ? 'relay' : 'all' })
  for (const track of media.getTracks()) {
    pc.addTransceiver(track, { direction: 'sendonly', streams: [media] })
  }
  try {
    const session = await negotiate(pc, sessionUrl(path, 'whip', token, tokenInQuery), token)
    return { pc, close: closer(pc, session, token) }
  } catch (err) {
    pc.close()
    throw err
  }
}
