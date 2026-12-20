'use client'

/**
 * The Live Room on its own, for the Live Room tests in CI (fork): the real
 * room view against a real MediaMTX, with no API, accounts or polling. Off
 * unless the app was built with NEXT_PUBLIC_PLAYER_HARNESS=1, so it never
 * ships live.
 *
 *   /harness/live?as=a            I'm "a": my camera goes to cam-a
 *   /harness/live?as=b&see=a,c    I'm "b" and the room shows cam-a and cam-c
 *   &off=a                        a's camera is off (as presence would say)
 *
 *   &slowcam=1500                 the camera takes that long to start
 *                                 (a slow permission or device)
 *   &slowjoin=1500                joining's camera and microphone take
 *                                 that long (a slow permission prompt)
 *   &claims=1                     one camera per person, against the
 *                                 test's stand-in server (/harness-api/…)
 *
 * Every RTCPeerConnection the page makes is kept on window.__pcs, and every
 * camera and microphone track on window.__tracks, so the tests can read
 * real byte counters and see which devices are still running.
 */
import * as React from 'react'
import { notFound, useSearchParams } from 'next/navigation'
import { LiveRoomView } from '@/components/live/live-room-view'
import { DEVICE_ID, type LivePerson, type LiveRoom, type LiveStream, type PollExtras } from '@/lib/live'

const BASE = 'live-media/p/harness'

export default function LiveHarness() {
  if (process.env.NEXT_PUBLIC_PLAYER_HARNESS !== '1') notFound()
  return (
    <React.Suspense>
      <Harness />
    </React.Suspense>
  )
}

type Tracked = { __pcs?: RTCPeerConnection[]; __pcPatched?: boolean; __tracks?: MediaStreamTrack[] }

function track(slowCamMs: number, slowJoinMs: number) {
  const w = window as unknown as Tracked & { RTCPeerConnection: typeof RTCPeerConnection }
  if (w.__pcPatched) return
  w.__pcPatched = true
  w.__pcs = []
  w.__tracks = []
  const md = navigator.mediaDevices
  const gum = md.getUserMedia.bind(md)
  md.getUserMedia = async (c?: MediaStreamConstraints) => {
    const s = await gum(c)
    s.getTracks().forEach((t) => w.__tracks!.push(t))
    // Joining asks for both at once; turning the camera on asks for video alone.
    if (slowCamMs > 0 && c?.video && !c.audio) await new Promise((r) => setTimeout(r, slowCamMs))
    if (slowJoinMs > 0 && c?.video && c.audio) await new Promise((r) => setTimeout(r, slowJoinMs))
    return s
  }
  const Original = w.RTCPeerConnection
  w.RTCPeerConnection = class extends Original {
    constructor(config?: RTCConfiguration) {
      super(config)
      w.__pcs!.push(this)
    }
  } as typeof RTCPeerConnection
}

function Harness() {
  const q = useSearchParams()
  const me = q.get('as') ?? 'a'
  const seeParam = q.get('see') ?? ''
  const offParam = q.get('off') ?? ''
  const slowCam = Number(q.get('slowcam') ?? 0)
  const slowJoin = Number(q.get('slowjoin') ?? 0)
  const [ready, setReady] = React.useState(false)
  React.useEffect(() => {
    track(slowCam, slowJoin)
    // Patched before the room makes any connection.
    const t = window.setTimeout(() => setReady(true), 0)
    return () => window.clearTimeout(t)
  }, [slowCam, slowJoin])
  // Kept the same between renders: a new room object would reconnect
  // every camera.
  // window.__renew() hands the room fresh credentials, as a long session
  // does every few hours; nothing should reconnect for it.
  const [token, setToken] = React.useState('harness')
  React.useEffect(() => {
    ;(window as unknown as { __renew?: () => void }).__renew = () => setToken((t) => `${t}+`)
  }, [])
  const room = React.useMemo<LiveRoom>(
    () => ({ token, base: '', my_cam: `/${BASE}/cam-${me}`, ice_servers: [], can_manage: false, streams: [], expires_in: 43200 }),
    [me, token],
  )
  const streams = React.useMemo<LiveStream[]>(
    () =>
      seeParam
        .split(',')
        .filter(Boolean)
        .map((id) => ({ path: `${BASE}/cam-${id}`, kind: 'cam', user_id: id, name: id.toUpperCase() })),
    [seeParam],
  )
  const people = React.useMemo<LivePerson[]>(() => {
    const off = new Set(offParam.split(',').filter(Boolean))
    return seeParam
      .split(',')
      .filter(Boolean)
      .map((id) => ({ id, name: id.toUpperCase(), guest: false, cam: 'live', watch: 'live', video: off.has(id) ? 'off' : 'on' }))
  }, [seeParam, offParam])
  // One camera per person, against the test's stand-in for the server.
  const claims = q.get('claims') === '1'
  const [poll, setPoll] = React.useState<PollExtras | undefined>(undefined)
  React.useEffect(() => {
    if (!claims) return
    const t = setInterval(async () => {
      const res = await fetch(`/harness-api/poll?who=${me}&device=${DEVICE_ID}`).catch(() => null)
      if (res?.ok) setPoll((await res.json()) as PollExtras)
    }, 1000)
    return () => clearInterval(t)
  }, [claims, me])
  const publisher = (body: Record<string, unknown>) =>
    fetch('/harness-api/publisher', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ who: me, device: DEVICE_ID, ...body }),
      keepalive: true,
    })
  if (!ready) return null
  return (
    <div className="h-screen bg-bg-primary text-text-primary">
      <LiveRoomView
        room={room}
        streams={streams}
        people={people}
        title={`Harness ${me}`}
        poll={claims ? poll : undefined}
        claimCamera={
          claims
            ? async (take) => {
                const res = await publisher({ take })
                if (res.status === 409) return { held: 'elsewhere' as const }
                const b = (await res.json().catch(() => null)) as { since?: number } | null
                return { held: 'mine' as const, since: b?.since }
              }
            : undefined
        }
        releaseCamera={claims ? () => void publisher({ release: true }).catch(() => null) : undefined}
      />
    </div>
  )
}
