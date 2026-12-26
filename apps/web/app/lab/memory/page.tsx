'use client'

/**
 * Preview only: what going in and out of Picture changes, and from tool to
 * tool, leaves in memory. One button runs all of it, unattended; the Mac's own
 * figures are logged beside it (docs/player-memory.md), by the clock here.
 *
 * Every visit is of test cuts only, in turn: a pair, the same again, the pair
 * the other way round, and another pair.
 */
import * as React from 'react'
import { notFound } from 'next/navigation'
import { TwinPlayer, NO_MAP, type Keep, type TwinSide } from '@/components/editorial/twin-player'
import { useVideoPlayer } from '@/hooks/use-video-player'
import { withBasePath } from '@/lib/base-path'
import { attach, park, streams } from '@/lib/kept-stream'
import { waitingNow } from '@/lib/video-pool'
import { linksFor, type Shot } from '@/lib/twin-coverage'
import type { Link } from '@/lib/twin-links'
import quick from '../../harness/twin/quick.json'

const OLD = 86400
const NEW = 90100
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const LINKS = linksFor(quick.old as Shot[], quick.new as Shot[]).map(([a, b, c, d, w]): Link => [a + NEW, b + NEW, c + OLD, d + OLD, w])
const BACK = LINKS.map(([a, b, c, d, w]): Link => [c - OLD + NEW, d - OLD + NEW, a - NEW + OLD, b - NEW + OLD, w]).sort((x, y) => x[0] - y[0])
/** [earlier, later, what goes with what]: 1080p, the same turned round, and small. */
const PAIRS: [string, string, Link[]][] = [['hold24', 'hnew24', LINKS], ['hold24', 'hnew24', LINKS], ['hnew24', 'hold24', BACK], ['qold24', 'qnew24', LINKS]]

const WAYS: { name: string; say: string; spares: number; keep: Keep; carried: boolean }[] = [
  { name: 'none', say: 'no spares, all made anew (main today)', spares: 0, keep: 'none', carried: false },
  { name: 'disposable', say: 'three spares, all made anew (#428)', spares: 3, keep: 'none', carried: false },
  { name: 'spares', say: 'three spares kept', spares: 3, keep: 'spares', carried: false },
  { name: 'none405', say: 'no spares, later cut carried (as #405)', spares: 0, keep: 'none', carried: true },
  { name: 'disposable405', say: 'three spares made anew, later cut carried', spares: 3, keep: 'none', carried: true },
  { name: 'kept405', say: 'spares and earlier cut kept, later cut carried', spares: 3, keep: 'earlier', carried: true },
]
const VIEWS = [
  { name: 'anew', say: 'one viewer, made anew for each tool (main today)' },
  { name: 'same', say: 'one viewer carried from tool to tool (as #405)' },
  { name: 'films', say: 'one viewer carried, the film changing, its stream made anew' },
  { name: 'handed', say: 'one viewer carried, the film changing, its stream handed on' },
]
const handed = { attach, release: (h: Parameters<typeof park>[0], v: HTMLVideoElement) => void park(h, v) }

const clock = () => new Date().toTimeString().slice(0, 8)
const mid = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0

function Viewer({ src, hand }: { src: string; hand: boolean }) {
  const { videoRef } = useVideoPlayer(src, { detached: true, stream: hand ? handed : undefined })
  return <video ref={videoRef} muted playsInline className="h-40" data-viewer="" />
}

export default function MemoryLab() {
  if (process.env.NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS !== '1') notFound()
  return <Lab />
}

function Lab() {
  const [state, setState] = React.useState('ready')
  const [log, setLog] = React.useState<string[]>([])
  const [busy, setBusy] = React.useState(false)
  const [visits, setVisits] = React.useState(100)
  const [twin, setTwin] = React.useState<{ way: number; pair: number; id: string } | null>(null)
  const [view, setView] = React.useState<{ key: number; src: string; hand: boolean; at: number } | null>(null)
  const say = (s: string) => setLog((l) => [...l, `${clock()} ${s}`])

  /** Streams made meanwhile, whoever makes them. */
  const counting = () => {
    const w = window as unknown as Record<string, typeof MediaSource | undefined>
    const was: Record<string, typeof MediaSource> = {}
    const n = { made: 0 }
    for (const name of ['MediaSource', 'ManagedMediaSource']) {
      const Base = w[name]
      if (!Base) continue
      was[name] = Base
      w[name] = class extends Base {
        constructor() {
          super()
          n.made++
        }
      }
    }
    return { n, stop: () => Object.assign(window, was) }
  }
  const sent = async (id: string) => {
    const c = await (await fetch(withBasePath(`/lab/cold/${id}/count`), { cache: 'no-store' })).json()
    return `${c.asked} pieces, ${(c.bytes / 1e6).toFixed(0)} MB`
  }
  const until = async (ok: () => boolean, most: number) => {
    const t0 = performance.now()
    while (!ok() && performance.now() - t0 < most) await new Promise((r) => requestAnimationFrame(r))
    return ok() ? performance.now() - t0 : -1
  }
  const up = (v?: HTMLVideoElement | null) => !!v && v.readyState >= 3 && !v.seeking && v.style.opacity !== '0'

  const changes = async (i: number) => {
    const way = WAYS[i]
    const id = `light-${way.name}-${Date.now().toString(36)}`
    say(`START ${way.name}: ${way.say}, ${visits} visits`)
    const count = counting()
    const picture: number[] = []
    const ready: number[] = []
    const moving: number[] = []
    let late = 0
    let firstTen = 0
    for (let k = 0; k < visits; k++) {
      setState(`${way.name}: visit ${k + 1} of ${visits}`)
      setTwin({ way: i, pair: k % PAIRS.length, id })
      const stage = () => [...document.querySelectorAll('[data-stage]')].map((s) => s.querySelector<HTMLVideoElement>('video:not([data-spare])'))
      const all = () => [...document.querySelectorAll<HTMLVideoElement>('[data-stage] video')]
      const a = await until(() => stage().length === 2 && stage().every(up), 10_000)
      const b = await until(() => all().length === 2 + way.spares && all().every(up), 10_000)
      if (a < 0 || b < 0) late++
      else {
        picture.push(a)
        ready.push(a + b)
      }
      // Two visits in three it's played a while, and left as it plays.
      if (k % 3 !== 2) {
        const from = stage().map((v) => v?.currentTime ?? 0)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
        const m = await until(() => stage().some((v, n) => (v?.currentTime ?? 0) > from[n] + 0.04), 3000)
        if (m >= 0) moving.push(m)
        await wait(1100)
      }
      setTwin(null)
      await until(() => !document.querySelector('[data-stage]'), 1000)
      await wait(150)
      if (k === 9) firstTen = count.n.made
      if ((k + 1) % 25 === 0) say(`${way.name}: ${k + 1} visits, ${count.n.made} streams made`)
    }
    count.stop()
    const w = waitingNow()
    say(`${way.name}: ${count.n.made} streams made (${firstTen} in the first ten visits); sent ${await sent(id)}; both pictures up ${mid(picture).toFixed(0)} ms, all players ready ${mid(ready).toFixed(0)} ms, moving ${mid(moving).toFixed(0)} ms after Play (middle of ${picture.length}); ${late} never came; waiting now: ${Object.entries(w).map(([n, x]) => `${n} ${x}`).join(', ')}`)
    setState(`${way.name}: after, nothing open`)
    say(`REST ${way.name}`)
    await wait(30_000)
    say(`END ${way.name}`)
  }

  const viewer = async (i: number) => {
    const v = VIEWS[i]
    say(`START viewer ${v.name}: ${v.say}, ${visits} times`)
    const count = counting()
    const back: number[] = []
    let late = 0
    const films = ['hold24', 'hnew24']
    for (let k = 0; k < visits; k++) {
      setState(`viewer ${v.name}: ${k + 1} of ${visits}`)
      const film = v.name === 'anew' || v.name === 'same' ? films[0] : films[k % 2]
      const src = withBasePath(`/lab/cuts/${film}/cut.m3u8`)
      setView({ key: v.name === 'anew' ? k : -1, src, hand: v.name === 'handed', at: k })
      await wait(30)
      const one = () => document.querySelector<HTMLVideoElement>('[data-viewer]')
      const t = await until(() => up(one()), 10_000)
      if (t < 0) late++
      else back.push(t)
      if (k % 3 !== 2) {
        await one()?.play().catch(() => {})
        await wait(500)
        if (v.name !== 'same') one()?.pause()
      }
      if (v.name === 'anew') {
        setView(null)
        await wait(80)
      }
    }
    count.stop()
    setView(null)
    say(`viewer ${v.name}: ${count.n.made} streams made; picture up ${mid(back).toFixed(0)} ms (middle of ${back.length}); ${late} never came`)
    setState(`viewer ${v.name}: after, nothing open`)
    say(`REST viewer ${v.name}`)
    await wait(20_000)
    say(`END viewer ${v.name}`)
  }

  const run = async (jobs: (() => Promise<void>)[]) => {
    setBusy(true)
    say(`BEGIN; kept so far: ${streams.made} made, ${streams.handed} handed on`)
    await wait(8000)
    for (const j of jobs) await j()
    say(`DONE; kept: ${streams.made} made, ${streams.handed} handed on, ${streams.lost} lost`)
    setState('every one done')
    setBusy(false)
  }

  const side = (id: string, film: string, old: boolean): TwinSide => ({
    assetId: '', versionId: null, label: old ? 'Earlier cut' : 'Later cut', fps: 24, startFrame: old ? OLD : NEW, frameOffset: 0,
    src: withBasePath(`/lab/cold/${id}/${film}/cut.m3u8`),
  })
  const sides = React.useMemo(() => twin && { from: side(twin.id, PAIRS[twin.pair][0], true), to: side(twin.id, PAIRS[twin.pair][1], false) }, [twin])
  const way = twin && WAYS[twin.way]
  const button = 'rounded bg-bg-tertiary px-2 py-1 text-xs text-text-primary disabled:opacity-40'
  return (
    <main className="min-h-screen bg-bg-primary p-4 text-text-primary">
      <div className="flex flex-wrap gap-1.5">
        <button type="button" disabled={busy} className={button} onClick={() => void run([...WAYS.map((_, i) => () => changes(i)), ...VIEWS.map((_, i) => () => viewer(i))])}>Everything</button>
        <button type="button" disabled={busy} className={button} onClick={() => setVisits((n) => (n === 100 ? 6 : n === 6 ? 200 : 100))}>Visits: {visits}</button>
        {WAYS.map((w, i) => <button key={w.name} type="button" disabled={busy} className={button} onClick={() => void run([() => changes(i)])}>{w.name}</button>)}
        {VIEWS.map((w, i) => <button key={w.name} type="button" disabled={busy} className={button} onClick={() => void run([() => viewer(i)])}>viewer {w.name}</button>)}
      </div>
      <p className="mt-2 font-mono text-xs">{state}</p>
      <div className="mt-2 max-w-3xl" style={{ minHeight: 200 }}>
        {sides && way && twin && (
          <TwinPlayer from={sides.from} to={sides.to} gang={NO_MAP} links={PAIRS[twin.pair][2]} spares={way.spares} keep={way.keep} carried={way.carried} stageHeight={90} />
        )}
        {view && <Viewer key={view.key} src={view.src} hand={view.hand} />}
      </div>
      <div className="mt-2 whitespace-pre-wrap font-mono text-[11px]" data-log="">{log.join('\n')}</div>
    </main>
  )
}
