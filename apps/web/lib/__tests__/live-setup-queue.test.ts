import { describe, expect, it } from 'vitest'
import { SETUP_PRIORITY, SetupQueue } from '../live'
import { CAMERA_FLOW, flowStep, PROGRAM_FLOW, startFlow, type FlowLimits, type FlowSample } from '../live-watchdog'

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('a few connections set up at a time, most important first', () => {
  it('runs up to the limit and starts the next as one finishes', async () => {
    const q = new SetupQueue(2)
    const order: string[] = []
    const take = (name: string, p: number) => q.acquire(p).then((release) => (order.push(name), release))
    const a = take('cam1', SETUP_PRIORITY.picture)
    const b = take('cam2', SETUP_PRIORITY.picture)
    const c = take('cam3', SETUP_PRIORITY.picture)
    const d = take('program', SETUP_PRIORITY.program)
    const e = take('voice', SETUP_PRIORITY.voice)
    await tick()
    expect(order).toEqual(['cam1', 'cam2'])
    expect(q.busy).toEqual({ running: 2, waiting: 3 })
    ;(await a)()
    await tick()
    expect(order).toEqual(['cam1', 'cam2', 'program'])
    ;(await b)()
    await tick()
    expect(order).toEqual(['cam1', 'cam2', 'program', 'voice'])
    const r = await d
    r()
    r() // twice is harmless
    await tick()
    expect(order.at(-1)).toBe('cam3')
    expect(q.busy.running).toBe(2)
    ;(await c)()
    ;(await e)()
    expect(q.busy).toEqual({ running: 0, waiting: 0 })
  })

  it('a setup called off while waiting leaves the queue', async () => {
    const q = new SetupQueue(1)
    const first = await q.acquire()
    const ctl = new AbortController()
    const waiting = q.acquire(SETUP_PRIORITY.picture, ctl.signal)
    ctl.abort()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
    expect(q.busy.waiting).toBe(0)
    first()
    expect(q.busy.running).toBe(0)
  })
})

describe('frozen-stream watchdog', () => {
  const vis = { ok: true, expectVideo: true, hidden: false }
  /** Feeds a sample every second from `from` to `to` (ms). */
  const feed = (limits: FlowLimits, from: number, to: number, at: (t: number) => Partial<FlowSample>, s = startFlow(from)) => {
    let r = { state: s, stalled: null as ReturnType<typeof flowStep>['stalled'] }
    const seen: { t: number; stalled: string | null }[] = []
    for (let t = from + 1000; t <= to; t += 1000) {
      r = flowStep(r.state, { ...vis, ...at(t) } as FlowSample, t, limits)
      seen.push({ t, stalled: r.stalled })
    }
    return { ...r, firstStall: seen.find((x) => x.stalled) ?? null }
  }

  it('the program: a picture that stops for 8 s is stalled, even with sound', () => {
    const r = feed(PROGRAM_FLOW, 0, 20_000, (t) => ({ video: t < 5000 ? t : 5000, audio: t, framesDecoded: t < 5000 ? t : 5000 }))
    expect(r.firstStall).toEqual({ t: 13_000, stalled: 'picture' })
  })

  it('bytes arriving but no frames decoding is stalled', () => {
    const r = feed(PROGRAM_FLOW, 0, 20_000, (t) => ({ video: t, audio: t, framesDecoded: t < 3000 ? t : 3000 }))
    expect(r.firstStall).toEqual({ t: 11_000, stalled: 'decode' })
  })

  it('not while the tab is hidden, and the clock starts again when it comes back', () => {
    const hidden = (t: number) => t > 2000 && t < 30_000
    const r = feed(PROGRAM_FLOW, 0, 35_000, (t) => ({ video: t, audio: t, framesDecoded: hidden(t) || t >= 30_000 ? 2000 : t, hidden: hidden(t) }))
    // Visible again at 30 s with frames still not moving: stalled 8 s later.
    expect(r.firstStall).toBeNull()
    const more = feed(PROGRAM_FLOW, 35_000, 40_000, () => ({ video: 1e9, audio: 1e9, framesDecoded: 2000 }), r.state)
    expect(more.firstStall).toEqual({ t: 38_000, stalled: 'decode' })
  })

  it('a browser that reports no decoded-frame count is not judged on it', () => {
    const r = feed(PROGRAM_FLOW, 0, 60_000, (t) => ({ video: t, audio: t }))
    expect(r.firstStall).toBeNull()
  })

  it('a promised picture whose statistics never appear is stalled after the grace', () => {
    const r = feed(CAMERA_FLOW, 0, 30_000, (t) => ({ audio: t }))
    expect(r.firstStall).toEqual({ t: 15_000, stalled: 'missing' })
  })

  it('a camera the server sends no picture for (joined with the microphone) is fine', () => {
    const r = feed(CAMERA_FLOW, 0, 60_000, (t) => ({ audio: t, expectVideo: false }))
    expect(r.firstStall).toBeNull()
  })

  it('a camera that is off (sound still coming) is not stalled', () => {
    const r = feed(CAMERA_FLOW, 0, 60_000, (t) => ({ video: 500, framesDecoded: 20, audio: t }))
    expect(r.firstStall).toBeNull()
  })

  it('a camera with nothing at all for 12 s is stalled', () => {
    const r = feed(CAMERA_FLOW, 0, 30_000, (t) => ({ video: t < 2000 ? t : 2000, audio: t < 2000 ? t : 2000 }))
    expect(r.firstStall).toEqual({ t: 14_000, stalled: 'all' })
  })

  it('statistics that stop answering are a stall after a while, not at once', () => {
    const r = feed(PROGRAM_FLOW, 0, 30_000, (t) => (t <= 3000 ? { video: t, audio: t } : { ok: false }))
    expect(r.firstStall).toEqual({ t: 18_000, stalled: 'nostats' })
  })

  it('counters that start again (a new connection) count as moving', () => {
    let r = flowStep(startFlow(0), { ...vis, video: 900 }, 1000, PROGRAM_FLOW)
    r = flowStep(r.state, { ...vis, video: 900 }, 8000, PROGRAM_FLOW)
    expect(flowStep(r.state, { ...vis, video: 3 }, 9000, PROGRAM_FLOW).stalled).toBeNull()
  })
})
