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

async function negotiate(
  pc: RTCPeerConnection,
  url: string,
  token: string,
): Promise<string | null> {
  const offer = await pc.createOffer()
  await pc.setLocalDescription(offer)
  await waitForCandidates(pc)
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/sdp', Authorization: `Bearer ${token}` },
    body: pc.localDescription?.sdp ?? offer.sdp,
  })
  if (res.status === 401) throw new Error('Not allowed in this room')
  if (res.status === 404) throw new Error('Nothing is on air there')
  if (!res.ok) throw new Error(`The live server answered ${res.status}`)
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
): Promise<LiveSession> {
  const pc = new RTCPeerConnection({ iceServers })
  pc.addTransceiver('video', { direction: 'recvonly' })
  pc.addTransceiver('audio', { direction: 'recvonly' })
  const stream = new MediaStream()
  pc.addEventListener('track', (e) => {
    stream.addTrack(e.track)
    onStream(stream)
  })
  try {
    const session = await negotiate(pc, sessionUrl(path, 'whep', token, tokenInQuery), token)
    return { pc, close: closer(pc, session, token) }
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
): Promise<LiveSession> {
  const pc = new RTCPeerConnection({ iceServers })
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
