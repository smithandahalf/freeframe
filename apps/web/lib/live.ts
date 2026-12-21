import type { Health, RoomUpload } from './live-health'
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
  /** Whether their camera is sending a picture (fork): off for camera off
   *  or audio only, so others show their name instead of a frozen frame.
   *  Absent from older browsers: on. */
  video?: 'on' | 'off'
  /** How their connection is doing (Room Health; fork): their most
   *  recent window's numbers. */
  health?: Health
  /** How many windows or devices they're watching from, when more than one. */
  sessions?: number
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
  video?: 'on' | 'off'
  /** Room Health numbers for the next poll (fork). */
  health?: Health
  /** Auto would step up (asks the room): the program, or my webcam, to
   *  `level`, costing `kbps` more per viewer. */
  want?: UpgradeAsk
}

export interface UpgradeAsk {
  kind: 'program' | 'camera'
  level: number
  kbps: number
}

/** The member poll's query: presence, Room Health and an upgrade ask. */
export function pollQuery(self: SelfState): string {
  const q = new URLSearchParams({ cam: self.cam, watch: self.watch, video: self.video ?? 'on', device: DEVICE_ID })
  const h = self.health ?? {}
  for (const [k, v] of Object.entries(h)) {
    if (v === undefined || v === null) continue
    q.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v))
  }
  if (self.want) {
    q.set(`want_${self.want.kind}`, String(self.want.kbps))
    q.set(`want_${self.want.kind}_level`, String(self.want.level))
  }
  return q.toString()
}

/** What a poll answers besides the streams (fork). */
export interface PollExtras {
  /** Who sends my camera: this window, another of mine, or nobody. */
  publisher?: 'mine' | 'elsewhere' | 'none'
  room?: RoomUpload
  /** The answer to my ask: for that kind and level only. */
  upgrade?: { kind: UpgradeAsk['kind']; level: number; status: 'granted' | 'wait'; expires_in?: number }
  /** When the window that now holds my camera took it (server ms). */
  publisher_since?: number
  /** The home upload is over its ceiling and this window was picked to
   *  step down once: its webcam, or its program. id: once per ask. */
  shed?: { kind: 'camera' | 'program'; id: number }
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
  /** Seconds the token and relay credentials stay good (fork); fresh ones
   *  are fetched well before (renewAfterMs). Absent from older servers. */
  expires_in?: number
}

/** When to fetch fresh room credentials: at 80% of their life, and not
 *  more often than once a minute. */
export function renewAfterMs(expiresIn: number | undefined): number {
  if (!expiresIn || expiresIn <= 0) return 0
  return Math.max(60, expiresIn * 0.8) * 1000
}

/** A guest's token also goes in the URL, where MediaMTX's session list shows
 * it, so revoking guest links can drop guests who are already watching. */
/**
 * This page load (fork): one window or device. A person can watch from as
 * many as they like; only the one holding their camera may send it (the
 * server names it by this). A new id per load, so a duplicated tab is a
 * different window, and a reload lets go of the camera on the way out.
 */
export const DEVICE_ID: string =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `d-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`

function sessionUrl(path: string, verb: 'whip' | 'whep', token: string, inQuery: boolean): string {
  const url = new URL(`${window.location.origin}${path}/${verb}`)
  if (inQuery) url.searchParams.set('token', token)
  // Sending a camera says which window it's from (one sender per person).
  if (verb === 'whip') url.searchParams.set('device', DEVICE_ID)
  return url.toString()
}

/** Every connection this page has open, for Room Health's totals. */
export const openSessions = new Set<{ pc: RTCPeerConnection; kind: 'watch' | 'publish'; path: string }>()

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
  /** Sound only (fork): the offer asks for no picture, so the server has
   *  no video to send this viewer. For cameras when someone has turned
   *  other people's cameras off to save data. */
  audioOnly?: boolean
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

/** Why connecting failed (fork), so each is met in its own way: off air
 *  waits, the network and the server retry with growing pauses, a timeout
 *  retries (an encoder may still be starting), access refused stops pressing. */
export type LiveFailure = 'network' | 'timeout' | 'server' | 'auth' | 'blocked' | 'media'

export class LiveError extends Error {
  kind: LiveFailure
  status?: number
  constructor(kind: LiveFailure, message: string, status?: number) {
    super(message)
    this.name = 'LiveError'
    this.kind = kind
    this.status = status
  }
}

/** How long to wait before trying again (fork): quick at first, for a
 *  hiccup, doubling to a cap, with a random spread so a room of people
 *  who all dropped at once don't all come back on the same second. */
export function retryDelay(attempt: number, opts: { first?: number; cap?: number; random?: () => number } = {}): number {
  const first = opts.first ?? 1000
  const cap = opts.cap ?? 30_000
  const base = Math.min(cap, first * 2 ** Math.max(0, attempt))
  const r = (opts.random ?? Math.random)()
  return Math.round(base * (0.7 + 0.6 * r))
}

/** How long a connection may take to set up (fork). A lighter copy of the
 *  program is encoded on demand, and MediaMTX gives its encoder 15 s to
 *  start, so those get longer than a direct feed. */
export function setupDeadline(path: string): number {
  return /program-(lite|cell|bal)$/.test(path) ? 25_000 : 12_000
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

export interface SetupOptions {
  /** Give up after this long (ms), counted once this setup's turn comes. */
  timeoutMs?: number
  /** Abandon setting up (the viewer left, or the stream changed). */
  signal?: AbortSignal
  /** Which setups go first when several wait (SETUP_PRIORITY). */
  priority?: number
}

/** Setups that go first: the program and my own camera, then the voices
 *  of people whose pictures I've turned off, then everyone's cameras. */
export const SETUP_PRIORITY = { program: 0, mine: 0, voice: 1, picture: 2 } as const

/**
 * How many connections set themselves up at once (fork). When a room
 * comes back after an outage, everyone's program and every camera would
 * otherwise all reconnect in the same second, each one a request to the
 * server and an encoder or path to start; a few at a time, most important
 * first, gets the program and voices back soonest and spares the server.
 */
export class SetupQueue {
  private running = 0
  private waiting: { priority: number; seq: number; go: () => void; signal?: AbortSignal; fail: (e: unknown) => void }[] = []
  private seq = 0
  constructor(public limit: number) {}

  /** Waits for a turn; resolves a release function (safe to call twice). */
  acquire(priority: number = SETUP_PRIORITY.picture, signal?: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException('Cancelled', 'AbortError'))
      const entry = {
        priority,
        seq: this.seq++,
        signal,
        go: () => {
          signal?.removeEventListener('abort', onAbort)
          this.running++
          let released = false
          resolve(() => {
            if (released) return
            released = true
            this.running--
            this.next()
          })
        },
        fail: reject,
      }
      const onAbort = () => {
        const i = this.waiting.indexOf(entry)
        if (i >= 0) this.waiting.splice(i, 1)
        reject(new DOMException('Cancelled', 'AbortError'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiting.push(entry)
      this.waiting.sort((a, b) => a.priority - b.priority || a.seq - b.seq)
      this.next()
    })
  }

  /** For tests and Room Health. */
  get busy() {
    return { running: this.running, waiting: this.waiting.length }
  }

  private next() {
    while (this.running < this.limit && this.waiting.length > 0) this.waiting.shift()!.go()
  }
}

export const setupQueue = new SetupQueue(3)

/** What an answer's status means (fork). */
export function failureFor(status: number, cfMitigated: string | null): LiveError | OffAirError {
  if (status === 404) return new OffAirError()
  if (status === 401 || status === 403) return new LiveError('auth', 'Not allowed in this room', status)
  if (cfMitigated) return new LiveError('blocked', `Cloudflare ${cfMitigated} (${status})`, status)
  // 5xx: MediaMTX or the proxy in front of it is down or restarting; an
  // encoder that didn't start in time answers this way too.
  if (status >= 500) return new LiveError('server', `Live server answered ${status}`, status)
  return new LiveError('server', `Live server answered ${status}`, status)
}

/** Abandoned on purpose (the viewer left, or what they watch changed):
 *  never retried. A timeout is a LiveError('timeout') instead. */
export function isCancelled(err: unknown): boolean {
  return (err as Error)?.name === 'AbortError'
}

async function negotiate(
  pc: RTCPeerConnection,
  url: string,
  token: string,
  stereo = false,
  opts: SetupOptions = {},
): Promise<string | null> {
  const timeoutMs = opts.timeoutMs ?? 12_000
  const ctl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    ctl.abort()
  }, timeoutMs)
  const onAbort = () => ctl.abort()
  if (opts.signal?.aborted) ctl.abort()
  opts.signal?.addEventListener('abort', onAbort)
  // After every step: past the deadline is a timeout (recoverable); called
  // off is a cancellation (not retried). Steps that can't be interrupted
  // (gathering candidates, setting descriptions) are checked when they end.
  const check = () => {
    if (timedOut) throw new LiveError('timeout', 'The live server took too long to answer')
    if (ctl.signal.aborted) throw new DOMException('Cancelled', 'AbortError')
  }
  try {
    const offer = await pc.createOffer()
    check()
    if (stereo && offer.sdp) offer.sdp = preferStereoOpus(offer.sdp)
    await pc.setLocalDescription(offer)
    check()
    await waitForCandidates(pc)
    check()
    let res: Response
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/sdp', Authorization: `Bearer ${token}` },
        body: pc.localDescription?.sdp ?? offer.sdp,
        signal: ctl.signal,
      })
    } catch (err) {
      check()
      throw new LiveError('network', "Couldn't reach the server for video (request blocked or no connection)")
    }
    check()
    // Cloudflare marks responses it blocked or challenged; anything else came
    // from Traefik or MediaMTX.
    if (!res.ok) throw failureFor(res.status, res.headers.get('cf-mitigated'))
    let answer: string
    try {
      answer = await res.text()
    } catch {
      check()
      throw new LiveError('network', 'The connection dropped while the live server was answering')
    }
    check()
    await pc.setRemoteDescription({ type: 'answer', sdp: answer })
    check()
    const location = res.headers.get('Location')
    return location ? new URL(location, url).toString() : null
  } catch (err) {
    // Anything that went wrong once the deadline passed was the deadline.
    if (timedOut && !(err instanceof LiveError && err.kind === 'timeout')) {
      throw new LiveError('timeout', 'The live server took too long to answer')
    }
    throw err
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onAbort)
  }
}

/** Once signalling's done, the media has this long to connect (fork);
 *  past it, the connection counts as failed and is set up again. */
export const CONNECT_DEADLINE_MS = 15_000

/** Waits for the media to connect after signalling: a timeout past the
 *  deadline, a network failure if it fails, a cancellation if called off. */
export function untilConnected(pc: RTCPeerConnection, ms = CONNECT_DEADLINE_MS, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (err?: unknown) => {
      clearTimeout(timer)
      pc.removeEventListener('connectionstatechange', check)
      signal?.removeEventListener('abort', cancel)
      if (err) reject(err)
      else resolve()
    }
    const check = () => {
      const s = pc.connectionState
      if (s === 'connected') done()
      else if (s === 'failed' || s === 'closed') done(new LiveError('network', "The video connection couldn't be made"))
    }
    const cancel = () => done(new DOMException('Cancelled', 'AbortError'))
    if (signal?.aborted) return cancel()
    timer = setTimeout(() => done(new LiveError('timeout', 'The video connection took too long to start')), ms)
    pc.addEventListener('connectionstatechange', check)
    signal?.addEventListener('abort', cancel)
    check()
  })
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
  options: WatchOptions & SetupOptions = {},
): Promise<LiveSession> {
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: options.relay ? 'relay' : 'all' })
  const receivers = [
    ...(options.audioOnly ? [] : [pc.addTransceiver('video', { direction: 'recvonly' }).receiver]),
    pc.addTransceiver('audio', { direction: 'recvonly' }).receiver,
  ]
  setBuffer(receivers, options.bufferMs ?? 0)
  const stream = new MediaStream()
  pc.addEventListener('track', (e) => {
    stream.addTrack(e.track)
    onStream(stream)
  })
  let release: (() => void) | null = null
  try {
    release = await setupQueue.acquire(options.priority ?? SETUP_PRIORITY.picture, options.signal)
    const session = await negotiate(pc, sessionUrl(path, 'whep', token, tokenInQuery), token, options.stereo, {
      timeoutMs: options.timeoutMs ?? setupDeadline(path),
      signal: options.signal,
    })
    try {
      await untilConnected(pc, CONNECT_DEADLINE_MS, options.signal)
    } catch (err) {
      closer(pc, session, token)()
      throw err
    } finally {
      release()
    }
    const entry = { pc, kind: 'watch' as const, path }
    openSessions.add(entry)
    const close = closer(pc, session, token)
    return {
      pc,
      close: () => {
        openSessions.delete(entry)
        close()
      },
      setBuffer: (ms: number) => setBuffer(receivers, ms),
    }
  } catch (err) {
    release?.()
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
  setup: SetupOptions = {},
): Promise<LiveSession> {
  // relay: only through the TURN relay (a project member set it, Feeds).
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: relay ? 'relay' : 'all' })
  for (const track of media.getTracks()) {
    pc.addTransceiver(track, { direction: 'sendonly', streams: [media] })
  }
  let release: (() => void) | null = null
  try {
    release = await setupQueue.acquire(setup.priority ?? SETUP_PRIORITY.mine, setup.signal)
    const session = await negotiate(pc, sessionUrl(path, 'whip', token, tokenInQuery), token, false, {
      timeoutMs: setup.timeoutMs ?? 12_000,
      signal: setup.signal,
    })
    try {
      await untilConnected(pc, CONNECT_DEADLINE_MS, setup.signal)
    } catch (err) {
      // MediaMTX already has the session: let it go too.
      closer(pc, session, token)()
      throw err
    } finally {
      release()
    }
    const entry = { pc, kind: 'publish' as const, path }
    openSessions.add(entry)
    const close = closer(pc, session, token)
    return {
      pc,
      close: () => {
        openSessions.delete(entry)
        close()
      },
    }
  } catch (err) {
    release?.()
    pc.close()
    throw err
  }
}

/**
 * The streams to show after a poll (fork). A poll whose stream list the
 * server couldn't get (MediaMTX's API hiccuped: `ok` false) changes
 * nothing. A stream missing from one good poll is kept for that poll and
 * dropped only if it's missing from the next too, so one odd answer never
 * tears down a picture that's playing; a feed that really stopped goes a
 * poll later (and its own connection already shows it waiting).
 *
 * Pure: the list and its miss counts go in together and come out new, so
 * a state updater React calls twice (Strict Mode) can't count a poll twice.
 */
export interface StreamsState {
  streams: LiveStream[]
  misses: Readonly<Record<string, number>>
}

export function nextStreams(state: StreamsState, next: LiveStream[], ok: boolean, needed = 2): StreamsState {
  if (!ok) return state
  const have = new Set(next.map((s) => s.path))
  const misses: Record<string, number> = {}
  const kept: LiveStream[] = []
  for (const s of state.streams) {
    if (have.has(s.path)) continue
    const n = (state.misses[s.path] ?? 0) + 1
    if (n < needed) {
      misses[s.path] = n
      kept.push(s)
    }
  }
  return { streams: [...next, ...kept], misses }
}
