import { describe, expect, it } from 'vitest'
import { SETUP_PRIORITY, SetupQueue } from '../live'
import { CAMERA_FLOW, flowStep, PROGRAM_FLOW, startFlow } from '../live-watchdog'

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
  it('the program: a picture that stops for 8 s is stalled, even with sound', () => {
    let s = startFlow(0)
    let r = flowStep(s, { video: 100, audio: 10 }, 1000, PROGRAM_FLOW)
    for (let t = 2000; t <= 8000; t += 1000) {
      r = flowStep(r.state, { video: 100, audio: 10 + t }, t, PROGRAM_FLOW)
      expect(r.stalled).toBeNull()
    }
    r = flowStep(r.state, { video: 100, audio: 99_999 }, 9000, PROGRAM_FLOW)
    expect(r.stalled).toBe('picture')
    s = r.state
    expect(flowStep(s, { video: 101, audio: 100_000 }, 9500, PROGRAM_FLOW).stalled).toBeNull()
  })

  it('a camera that is off (sound still coming) is not stalled', () => {
    let r = flowStep(startFlow(0), { video: 500, audio: 1 }, 1000, CAMERA_FLOW)
    for (let t = 2000; t <= 60_000; t += 1000) {
      r = flowStep(r.state, { video: 500, audio: t }, t, CAMERA_FLOW)
      expect(r.stalled).toBeNull()
    }
  })

  it('a camera with nothing at all for 12 s is stalled', () => {
    let r = flowStep(startFlow(0), { video: 5, audio: 5 }, 1000, CAMERA_FLOW)
    for (let t = 2000; t < 13_000; t += 1000) r = flowStep(r.state, { video: 5, audio: 5 }, t, CAMERA_FLOW)
    expect(r.stalled).toBeNull()
    expect(flowStep(r.state, { video: 5, audio: 5 }, 13_000, CAMERA_FLOW).stalled).toBe('all')
  })

  it('counters that start again (a new connection) count as moving', () => {
    let r = flowStep(startFlow(0), { video: 900 }, 1000, PROGRAM_FLOW)
    r = flowStep(r.state, { video: 900 }, 8000, PROGRAM_FLOW)
    expect(flowStep(r.state, { video: 3 }, 9000, PROGRAM_FLOW).stalled).toBeNull()
  })

  it('no counters at all: no judgement', () => {
    expect(flowStep(startFlow(0), {}, 60_000, PROGRAM_FLOW).stalled).toBeNull()
  })
})
