'use client'

/**
 * The pause lab (preview builds only, #391): 25 players of a generated clip
 * whose every frame shows its own number in black and white bands. Each plays
 * in turn and is paused at a random moment through the app's own pause; what
 * the app then says is on screen is kept beside it. One capture of the window
 * gives 25 pictures as they really are on the screen, to hold against that.
 * Nothing here comes from a film or an account.
 */
import * as React from 'react'
import { notFound } from 'next/navigation'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { displayedFrame, displayedTime } from '@/lib/displayed-frame'
import { frameReports } from '@/lib/video-frames'
import { pauseMode, pausePicture, screenRefresh, type PauseMode } from '@/lib/pause-picture'
import { playSection } from '@/lib/play-section'
import { playbackEngine, setPlaybackEngine } from '@/lib/playback-engine'
import { withBasePath } from '@/lib/base-path'

const N = 25
const RATES: Record<string, { num: number; den: number }> = {
  r24: { num: 24, den: 1 },
  r23976: { num: 24000, den: 1001 },
  r25: { num: 25, den: 1 },
  r5994: { num: 60000, den: 1001 },
}
type Test = 'pause' | 'step' | 'one frame' | 'shot end'
interface Row {
  i: number
  /** How far through a frame the pause was asked for. */
  asked: number
  /** The player's time in frames: when asked, the instant it was paused, and settled. */
  at?: number[]
  /** ms from asking to the player being paused. */
  latency: number
  /** The frame the app says is on screen, once settled. */
  says: number
  /** The same, the instant it was paused (a comment begun at once). */
  saidAtOnce: number
  /** The frame the player's own time is in. */
  time: number
  /** Seeks made after the pause: [from frame, to frame]. */
  moves: number[][]
  /** For a step: the frame it was stepped from. */
  from?: number
  /** In and Out set here, in frames. */
  marks: [number, number]
  reports: number
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const Cell = React.forwardRef<{ run: (test: Test) => Promise<Row> }, { i: number; rate: string }>(function Cell({ i, rate }, ref) {
  const r = RATES[rate]
  const { videoRef, seek } = useVideoPlayer(withBasePath(`/lab/${rate}/master.m3u8`), {
    detached: true,
    fps: r.num / r.den,
    startAt: () => (((i * 7) % 120) + 0.5) * (r.den / r.num),
  })
  const [row, setRow] = React.useState<Row | null>(null)
  React.useImperativeHandle(ref, () => ({
    run: async (test) => {
      const v = videoRef.current as HTMLVideoElement
      v.muted = true
      const until = performance.now() + 15000
      while ((v.readyState < 3 || v.seeking) && performance.now() < until) await wait(30)
      const frame = (t: number) => Math.floor((t * r.num) / r.den + 1e-6)
      const moves: number[][] = []
      let out: Row
      if (test === 'shot end') {
        // Shots of several lengths, on and around segment edges: the last frame stays.
        const seg = Math.round(r.num / r.den) * 2
        const a = i % 2 ? seg * (1 + (i % 4)) - (i % 3) : 13 + ((i * 53) % (seg * 4))
        const b = a + [2, 3, 6, 12, 25][i % 5]
        playSection(v, (t) => seek(t), (a * r.den) / r.num, (b * r.den) / r.num, r.num / r.den)
        await wait(1100 + ((b - a) * 1000 * r.den) / r.num)
        out = { i, asked: a, latency: 0, says: b - 1, saidAtOnce: b - 1, time: frame(v.currentTime), moves, marks: [a, b], reports: frameReports(v).reported }
      } else if (test === 'one frame') {
        const f = 20 + ((i * 37) % 220)
        playSection(v, (t) => seek(t), (f * r.den) / r.num, ((f + 1) * r.den) / r.num, r.num / r.den)
        await wait(1200)
        out = { i, asked: f, latency: 0, says: displayedFrame(v, r), saidAtOnce: f, time: frame(v.currentTime), moves, marks: [0, 0], reports: frameReports(v).reported }
      } else {
        const before = frameReports(v).reported
        await v.play()
        await wait(500 + Math.random() * 900)
        let last = v.currentTime
        const onTime = () => {
          last = v.currentTime
        }
        const t0 = performance.now()
        const frames = () => Number(((v.currentTime * r.num) / r.den).toFixed(3))
        const at = [frames()]
        const asked = at[0] % 1
        let paused = 0
        let saidAtOnce = -1
        let from: number | undefined
        const onSeeking = () => moves.push([frame(last), frame(v.currentTime)])
        await new Promise<void>((done) => {
          pausePicture(v, () => {
            paused = performance.now()
            at.push(frames())
            last = v.currentTime
            saidAtOnce = displayedFrame(v, r)
            if (test === 'step') {
              from = saidAtOnce
              seek(((from + 1.5) * r.den) / r.num)
            } else v.addEventListener('seeking', onSeeking)
            done()
          })
        })
        v.addEventListener('timeupdate', onTime)
        await wait(450)
        v.removeEventListener('timeupdate', onTime)
        v.removeEventListener('seeking', onSeeking)
        const says = displayedFrame(v, r)
        at.push(frames())
        out = {
          i,
          at,
          asked: Number(asked.toFixed(3)),
          latency: Number((paused - t0).toFixed(1)),
          says,
          saidAtOnce,
          time: frame(v.currentTime),
          moves,
          from,
          marks: [says, says + 1],
          reports: frameReports(v).reported - before,
        }
        void displayedTime
      }
      setRow(out)
      return out
    },
  }))
  return (
    <div className="h-[70px] w-[250px]">
      {/* 12 bands of 20 px; the picture's shape is 6:1. */}
      <video ref={videoRef} playsInline muted className="block h-[40px] w-[240px] bg-black" />
      <span className="font-mono text-[11px] text-text-secondary">{row ? `${row.says}${row.moves.length ? ' moved' : ''}` : '–'}</span>
    </div>
  )
})

export default function PauseLab() {
  if (process.env.NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS !== '1') notFound()
  return <Lab />
}

function Lab() {
  const [rate, setRate] = React.useState('r24')
  const [mode, setMode] = React.useState<PauseMode>('delayed')
  const [engine, setEngine] = React.useState<'current' | 'previous' | 'guarded'>('current')
  const [round, setRound] = React.useState(0)
  const [state, setState] = React.useState('ready')
  const cells = React.useRef<({ run: (test: Test) => Promise<Row> } | null)[]>([])
  const results = React.useRef<object[]>([])
  const run = async (test: Test) => {
    setState('loading')
    try {
      localStorage.setItem('ff-pause-mode', mode)
    } catch {
      // the usual way then
    }
    setPlaybackEngine(engine)
    cells.current = []
    setRound((n) => n + 1)
    await wait(1500)
    const rows: Row[] = []
    for (let i = 0; i < N; i++) {
      setState(`${test}: ${i + 1} of ${N}`)
      const c = cells.current[i]
      if (c) rows.push(await c.run(test))
    }
    results.current.push({ test, rate, mode: pauseMode(), engine: playbackEngine(), used: document.querySelector('video')?.dataset.engine, refreshMs: Number((screenRefresh() * 1000).toFixed(2)), rows })
    setState(`done ${results.current.length}: ${test}, ${rate}, ${mode}, ${engine}`)
  }
  const copy = () => {
    const ta = document.createElement('textarea')
    // Short, one line a run: asked frame, paused, settled / ms / at once > says / moves.
    ta.value = (results.current as { test: string; rate: string; mode: string; engine: string; refreshMs: number; rows: Row[] }[])
      .map((x) => `${x.test} ${x.rate} ${x.mode} ${x.engine} ${x.refreshMs}: ${x.rows.map((o) => `${(o.at ?? [o.asked]).join(',')}/${Math.round(o.latency)}/${o.saidAtOnce}>${o.says}${o.moves.map((m) => `/${m.join('-')}`).join('')}`).join(' ')}`)
      .join('\n')
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
    setState(`copied ${results.current.length}`)
  }
  const pick = <T extends string>(all: readonly T[], now: T, set: (x: T) => void) =>
    all.map((x) => (
      <button key={x} type="button" onClick={() => set(x)} className={`h-7 rounded px-2 text-xs ${x === now ? 'bg-accent text-white' : 'bg-white/10 text-text-secondary'}`}>
        {x}
      </button>
    ))
  const button = 'h-7 rounded bg-white/20 px-3 text-xs text-white'
  return (
    <main className="fixed inset-0 z-50 overflow-hidden bg-black">
      <div className="absolute left-5 top-4 flex w-[1300px] items-center gap-2">
        {pick(['r24', 'r23976', 'r25', 'r5994'] as const, rate as 'r24', setRate)}
        <span className="w-3" />
        {pick(['delayed', 'immediate', 'reported', 'forward'] as const, mode, setMode)}
        <span className="w-3" />
        {pick(['current', 'previous', 'guarded'] as const, engine, setEngine)}
        <span className="w-3" />
        <button type="button" className={button} onClick={() => void run('pause')}>Pause 25</button>
        <button type="button" className={button} onClick={() => void run('step')}>Step 25</button>
        <button type="button" className={button} onClick={() => void run('one frame')}>One-frame 25</button>
        <button type="button" className={button} onClick={() => void run('shot end')}>Ends 25</button>
        <button type="button" className={button} onClick={copy}>Copy</button>
        <span className="font-mono text-xs text-white">{state}</span>
      </div>
      {/* Corners, to find the grid in a capture. */}
      <div className="absolute left-[20px] top-[90px] h-[10px] w-[10px]" style={{ background: '#f0f' }} />
      <div className="absolute left-[1290px] top-[610px] h-[10px] w-[10px]" style={{ background: '#f0f' }} />
      <div key={round} className="absolute left-[40px] top-[110px] grid grid-cols-5" style={{ gridAutoRows: 96, gridTemplateColumns: 'repeat(5, 250px)' }}>
        {round > 0 && Array.from({ length: N }, (_, i) => (
          <Cell
            key={i}
            i={i}
            rate={rate}
            ref={(c) => {
              cells.current[i] = c
            }}
          />
        ))}
      </div>
    </main>
  )
}
