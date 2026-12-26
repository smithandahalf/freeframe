'use client'

/**
 * The two-player lab (preview builds only): Picture Changes' own players on
 * two numbered cuts of one film, measured off the screen at every refresh.
 *
 * - Scripts drive the two bare players (Gang off): how unevenly they start,
 *   what a change of speed or a seek costs. One line of commands, a = earlier,
 *   b = later: `a.play b.play wait=1500 b.rate=1.05 a.seek=300 a.pause`;
 *   `x8` first repeats it.
 * - Gang plays the film through and stops all over it, and every picture seen
 *   is held against the change map.
 *
 * - Holds: a quickly cut scene (and the first pair) played through with none
 *   to three further players for the cut that follows: how much of the time the
 *   picture that belongs there is up, the longest it isn't, and the shots never
 *   shown at all (lib/twin-coverage).
 *
 * Nothing from a film or an account.
 */
import * as React from 'react'
import { notFound } from 'next/navigation'
import Hls from 'hls.js'
import { NO_MAP, TwinPlayer, type Keep, type TwinHandle, type TwinSide } from '@/components/editorial/twin-player'
import { withBasePath } from '@/lib/base-path'
import { makeLinks, match, type Link } from '@/lib/twin-links'
import { coverage, linksFor, said, type Seen as Shown, type Shot } from '@/lib/twin-coverage'
import quick from '../../harness/twin/quick.json'
import tiny from '../../harness/twin/tiny.json'

const RATES: Record<string, number> = { '24': 24, '23976': 24000 / 1001, '5994': 60000 / 1001 }
const OLD = 86400
const NEW = 90100
const run = (a: number, n: number) => Array.from({ length: n }, (_, i) => a + i)
const CUT = {
  old: [...run(1000, 80), ...run(2000, 70), ...run(100, 100), ...run(500, 40), ...run(700, 120), ...run(1500, 30), ...run(2500, 100)],
  new: [...run(1000, 72), ...run(2000, 70), ...run(3000, 48), ...run(100, 100), ...run(700, 120), ...run(1600, 50), ...run(2500, 100)],
}
const PLAIN: Link[] = [[0, 72, 0, 72, 1], [72, 142, 80, 150, 1], [190, 290, 150, 250, 1], [290, 410, 290, 410, 1], [410, 460, 410, 440, 0], [460, 560, 440, 540, 1]]
const LINKS = PLAIN.map(([a, b, c, d, w]): Link => [a + NEW, b + NEW, c + OLD, d + OLD, w])
const GOES = makeLinks(PLAIN, null)
const pictures = (shots: Shot[]) => shots.flatMap(([first, n]) => run(first, n))
/** Each pair of cuts: their pictures, and what goes with what. */
const clipOf = (at: string, x: { old: number[][]; new: number[][] }) => {
  const plain = linksFor(x.old as Shot[], x.new as Shot[])
  return { at, cut: { old: pictures(x.old as Shot[]), new: pictures(x.new as Shot[]) }, plain, links: plain.map(([a, b, c, d, w]): Link => [a + NEW, b + NEW, c + OLD, d + OLD, w]) }
}
const CLIPS = {
  first: { at: '', cut: CUT, plain: PLAIN, links: LINKS },
  quick: clipOf('q', quick),
  /** Shots of one to eight frames. */
  tiny: clipOf('t', tiny),
  /** The quick scene at 1920 x 1080, for what it costs. */
  hd: clipOf('h', quick),
}
type Clip = keyof typeof CLIPS

const SCRIPTS: Record<string, string> = {
  starts: 'x12 a.seek=300 b.seek=300 wait=400 a.play b.play wait=1500 a.pause b.pause wait=300',
  'starts, rate 0 first': 'x8 a.seek=300 b.seek=300 wait=400 a.rate=0 b.rate=0 a.play b.play wait=700 a.rate=1 b.rate=1 wait=1200 a.pause b.pause wait=300',
  'speed, silent': 'x4 a.seek=300 b.seek=300 wait=400 a.play b.play wait=1200 a.rate=1.05 wait=500 a.rate=1 wait=700 a.rate=1.25 wait=400 a.rate=1 wait=700 a.pause b.pause wait=300',
  'speed, slower': 'x4 a.seek=300 b.seek=300 wait=400 a.play b.play wait=1200 a.rate=0.95 wait=500 a.rate=1 wait=700 a.rate=0.75 wait=400 a.rate=1 wait=700 a.pause b.pause wait=300',
  'speed, heard': 'x4 a.seek=300 b.seek=300 a.sound wait=400 a.play b.play wait=1200 a.rate=1.02 wait=600 a.rate=1 wait=700 a.pause b.pause wait=300',
  'speed, pitch let go': 'x4 a.seek=300 b.seek=300 a.pitch=0 wait=400 a.play b.play wait=1200 a.rate=1.05 wait=700 a.rate=1 wait=700 a.rate=1.25 wait=500 a.rate=1 wait=700 a.pause b.pause wait=300',
  'started one by one': 'x6 a.seek=300 b.seek=300 wait=400 b.play wait=800 a.play wait=1200 a.pause b.pause wait=300',
  'seek, playing': 'x6 a.seek=300 b.seek=300 wait=400 a.play b.play wait=1200 a.jump=360 wait=1200 a.pause b.pause wait=300',
  'seek, stopped and started': 'x6 a.seek=300 b.seek=300 wait=400 a.play b.play wait=1200 a.pause a.seek=360 a.play wait=1200 a.pause b.pause wait=300',
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
interface Seen {
  at: number
  a: number
  b: number
  ta: number
  tb: number
  heldA: boolean
  /** The later cut's is under a still, or stands. */
  heldB: boolean
  /** The earlier cut's picture is moving. */
  going: boolean
  note: string
}

export default function TwinLab() {
  if (process.env.NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS !== '1') notFound()
  return <Lab />
}

function Lab() {
  const [rate, setRate] = React.useState('24')
  const [gang, setGang] = React.useState(true)
  const [clip, setClip] = React.useState<Clip>('first')
  const [there, setThere] = React.useState(true)
  const [spares, setSpares] = React.useState(3)
  const [keep, setKeep] = React.useState<Keep>('none')
  /** Addresses never seen before, for a cold cache (lab/cold). */
  const [cold, setCold] = React.useState('')
  const [script, setScript] = React.useState(SCRIPTS.starts)
  const [state, setState] = React.useState('ready')
  const [log, setLog] = React.useState<string[]>([])
  const twin = React.useRef<TwinHandle>(null)
  const kept = React.useRef<string[]>([])
  const fps = RATES[rate]
  const sides = React.useMemo(() => {
    const side = (cut: 'old' | 'new'): TwinSide => ({
      assetId: '', versionId: null, label: cut === 'old' ? 'Earlier cut' : 'Later cut', fps: RATES[rate],
      startFrame: cut === 'old' ? OLD : NEW, frameOffset: 0, src: withBasePath(`/lab/${cold ? `cold/${cold}` : 'cuts'}/${CLIPS[clip].at}${cut}${rate}/cut.m3u8`),
    })
    return { old: side('old'), new: side('new') }
  }, [rate, clip, cold])
  const say = (line: string) => {
    kept.current.push(line)
    setLog((l) => [...l, line])
  }
  const films = () => [...document.querySelectorAll<HTMLVideoElement>('main [data-stage] video:not([data-spare])')]
  /** The earlier cut's player that's on screen. */
  const shown = () => {
    const every = [...(document.querySelector('main [data-stage]')?.querySelectorAll('video') ?? [])]
    return every.find((v) => v.style.zIndex !== '-1') ?? films()[0]
  }
  const up = () => ![...document.querySelectorAll<HTMLElement>('main [data-still]')].some((x) => x.style.visibility === 'visible')

  /** What both show, at every refresh. */
  const watch = () => {
    const c = document.createElement('canvas')
    c.width = 384
    c.height = 64
    const g = c.getContext('2d', { willReadFrequently: true })!
    const read = (pic: CanvasImageSource) => {
      g.drawImage(pic, 0, 0, 384, 64)
      const px = g.getImageData(0, 32, 384, 1).data
      let n = 0
      for (let b = 0; b < 12; b++) if (px[(b * 32 + 16) * 4] > 128) n |= 1 << b
      return n
    }
    const seen: Seen[] = []
    let on = true
    const stages = [...document.querySelectorAll('main [data-stage]')]
    const look = () => {
      if (!on) return
      requestAnimationFrame(look)
      const b = films()[1]
      const a = shown()
      if (!a || !b) return
      const still = stages[0].querySelector<HTMLCanvasElement>('[data-still]')
      const heldA = still?.style.visibility === 'visible'
      seen.push({ at: performance.now(), a: read(heldA ? still! : a), b: read(b), ta: a.currentTime * fps, tb: b.currentTime * fps, heldA, heldB: stages[1]?.querySelector<HTMLElement>('[data-still]')?.style.visibility === 'visible' || b.paused || b.seeking, going: !heldA && !a.paused && !a.seeking, note: stages[0].querySelector('[role=status]')?.textContent ?? '' })
    }
    requestAnimationFrame(look)
    return { seen, stop: () => (on = false) }
  }

  const drive = async (name: string, text: string) => {
    setGang(false)
    await wait(300)
    const times = Number(/^x(\d+)\s/.exec(text)?.[1] ?? 1)
    const words = text.replace(/^x\d+\s+/, '').trim().split(/\s+/)
    say(`${name} ${rate}: ${text}`)
    say('  after each step: clocks apart a-b, frames | ms to the first new picture a,b | longest a picture stayed a,b, ms')
    const sound = films().map((v) => v.muted)
    for (let k = 0; k < times; k++) {
      setState(`${name}: ${k + 1} of ${times}`)
      const [a, b] = films()
      a.muted = b.muted = true
      const w = watch()
      const line: string[] = []
      let label = ''
      for (const word of words) {
        const [what, value] = word.split('=')
        const [who, verb] = what.split('.')
        const v = who === 'a' ? a : b
        if (what === 'wait') {
          const from = w.seen.length
          const t0 = performance.now()
          await wait(Number(value))
          const part = w.seen.slice(from)
          const first = (s: 'a' | 'b') => Math.round((part.find((x) => x[s] !== (w.seen[from - 1] ?? part[0])?.[s])?.at ?? t0 - 1) - t0)
          const longest = (s: 'a' | 'b') => {
            let was = t0
            let most = 0
            part.forEach((x, i) => {
              if (i && x[s] !== part[i - 1][s]) {
                most = Math.max(most, x.at - was)
                was = x.at
              }
            })
            return Math.round(most)
          }
          const end = part.slice(-12)
          const mid = end.map((x) => x.ta - x.tb).sort((x, y) => x - y)[end.length >> 1] ?? 0
          const pics = end.filter((x) => CUT.old.indexOf(x.a) - CUT.new.indexOf(x.b) !== 0).length
          if (/play|rate|jump/.test(label)) line.push(`${label.trim()}: ${mid.toFixed(2)} | ${first('a')},${first('b')} | ${longest('a')},${longest('b')}${a.paused || b.paused ? '' : ` | pictures apart ${pics}/${end.length}`}`)
          label = ''
          continue
        }
        label += ` ${word}`
        if (verb === 'play') void v.play().catch((e: Error) => say(`  play refused: ${e.name}`))
        else if (verb === 'pause') v.pause()
        else if (verb === 'rate') v.playbackRate = Number(value)
        else if (verb === 'sound') v.muted = false
        else if (verb === 'pitch') v.preservesPitch = value !== '0'
        else if (verb === 'jump') v.currentTime = (Number(value) + 0.5) / fps
        else if (verb === 'seek') {
          v.currentTime = (Number(value) + 0.5) / fps
          const until = performance.now() + 5000
          while ((v.seeking || v.readyState < 3) && performance.now() < until) await wait(4)
        }
      }
      w.stop()
      for (const v of [a, b]) {
        v.pause()
        v.playbackRate = 1
        v.preservesPitch = true
      }
      say(`  ${k + 1}. ${line.join(' || ')}`)
    }
    films().forEach((v, i) => (v.muted = sound[i]))
    setState('done')
  }

  const key = (k: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
  const settled = async () => {
    const until = performance.now() + 8000
    const busy = () => films().some((v) => !v.paused || v.seeking) || [...document.querySelectorAll<HTMLElement>('main [data-still]')].some((c) => c.style.visibility === 'visible')
    // Twelve refreshes running, as the player itself counts, then a moment.
    let n = 0
    while (n < 12 && performance.now() < until) {
      await new Promise((r) => requestAnimationFrame(r))
      n = busy() ? 0 : n + 1
    }
    await wait(150)
  }
  const goTo = async (by: 'old' | 'new', f: number) => {
    twin.current?.scrub(by === 'old' ? f + OLD : null, by === 'new' ? f + NEW : null, by)
    twin.current?.scrubEnd()
    await settled()
  }

  /** The film through, held against the map; then stopped all over it. */
  const ganged = async (trims: boolean, without: string[] = [], short = false) => {
    const trace: string[] = []
    Object.assign(window, { __ffTrims: trims || undefined, __ffTold: trace, __ffWithout: without })
    say(`${trims ? 'gang, by speed' : 'gang'}${without.length ? `, without ${without.join(' and ')}` : ''}`)
    setGang(true)
    await wait(300)
    for (let k = 0; k < (short ? 1 : 2); k++) {
      setState(`gang: through, ${k + 1}`)
      await goTo('new', 0)
      const w = watch()
      trace.length = 0
      const t0 = performance.now()
      key(' ')
      const until = t0 + ((560 / fps) * 1000 + 6000)
      while (performance.now() < until && films()[1].currentTime * fps < 548) await wait(50)
      const going = twin.current?.isPlaying()
      if (going) key(' ')
      w.stop()
      const order: number[] = []
      CUT.new.forEach((_, f) => {
        const p = CUT.old[match(GOES, 'new', f).frame]
        if (order[order.length - 1] !== p) order.push(p)
      })
      // How far apart the two run, frames, while both are up: their clocks by
      // the map, and the pictures on screen.
      const clocks: number[] = []
      const pictures = new Map<number, number>()
      const wrong: string[] = []
      const stills: string[] = []
      let was = -1
      let near = 0
      let n = 0
      let from = 0
      let worst = 0
      w.seen.forEach((x, i) => {
        const f = CUT.new.indexOf(x.b)
        const at = order.indexOf(x.a)
        const before = w.seen[i - 1]
        if (i) worst = Math.max(worst, x.at - before.at)
        if (at < 0 || at < was - (x.heldA ? 1 : 0)) wrong.push(`${x.b}/${x.a}${x.heldA ? '*' : ''} at ${Math.round(x.at - t0)}`)
        if (at >= 0) was = at
        if (x.heldA && !before?.heldA) from = x.at
        if (!x.heldA && before?.heldA) stills.push(`${Math.round(x.at - from)} (${before.b}>${x.b})`)
        if (!x.heldA && f >= 0) {
          n++
          const l = PLAIN.find((y) => y[0] <= x.tb && x.tb < y[1])
          if (l && l[2] + x.tb - l[0] < l[3]) clocks.push(x.ta - (l[2] + x.tb - l[0]))
          const d = at - order.indexOf(CUT.old[match(GOES, 'new', f).frame])
          pictures.set(d, (pictures.get(d) ?? 0) + 1)
          if (Math.abs(at - order.indexOf(CUT.old[match(GOES, 'new', f).frame])) <= 1) near++
        }
      })
      say(`gang ${rate}, through ${k + 1}: ${w.seen.length} refreshes (longest gap ${Math.round(worst)} ms), wrong pictures ${wrong.length ? wrong.slice(0, 12).join(', ') : 'none'}; within a frame ${((near / (n || 1)) * 100).toFixed(1)}%; stills, ms: ${stills.join(', ')}${going ? '' : '; it stopped by itself'}`)
      const lag = new Map<number, number>()
      const gaps: string[] = []
      w.seen.forEach((x, i) => {
        if (i && x.at - w.seen[i - 1].at > 40) gaps.push(`${Math.round(x.at - w.seen[i - 1].at)} at ${Math.round(x.at - t0)}`)
        const d = CUT.new.indexOf(x.b) - Math.floor(x.tb + 1e-6)
        lag.set(d, (lag.get(d) ?? 0) + 1)
      })
      say(`  picture less clock, leader: ${[...lag].sort((p, q) => p[0] - q[0]).map(([d, c]) => `${d}: ${c}`).join(', ')}; page held up, ms: ${gaps.join(', ') || 'never'}`)
      say(`  ${trace.map((x) => x.replace(/^\d+/, (m) => String(Number(m) - Math.round(t0)))).join(' | ')}`)
      clocks.sort((p, q) => p - q)
      const c = (p: number) => (clocks[Math.min(clocks.length - 1, Math.floor(p * clocks.length))] ?? 0).toFixed(2)
      say(`  clocks apart, frames: middle ${c(0.5)}, 90% within ${c(0.05)} to ${c(0.95)}, most ${c(0)} to ${c(1)}; pictures apart: ${[...pictures].sort((p, q) => p[0] - q[0]).map(([d, k]) => `${d}: ${((k / (n || 1)) * 100).toFixed(1)}%`).join(', ')}`)
      await settled()
    }
    const bad: string[] = []
    let stops = 0
    const check = (what: string) => {
      const w = watch()
      return wait(60).then(() => {
        w.stop()
        const x = w.seen[w.seen.length - 1]
        const f = CUT.new.indexOf(x.b)
        const want = CUT.old[match(GOES, 'new', f).frame]
        stops++
        if (x.a !== want) bad.push(`${what}: ${x.b}/${x.a}, not ${want}`)
      })
    }
    if (short) return
    // Back in Gang from Independent, further back than it was, either leading.
    const joined: string[] = []
    for (let k = 0; k < 6; k++) {
      const by = k % 2 ? 'old' : 'new'
      setState(`gang: back from independent, ${k + 1}`)
      await goTo('new', 500)
      key(' ')
      await wait(1200)
      key(' ')
      await settled()
      setGang(false)
      await wait(200)
      // The other first: a click on the one selected plays it.
      films()[by === 'old' ? 1 : 0].click()
      await wait(100)
      if (!films()[by === 'old' ? 1 : 0].paused) films()[by === 'old' ? 1 : 0].click()
      await wait(100)
      films()[by === 'old' ? 0 : 1].click()
      await wait(100)
      await goTo(by, by === 'old' ? 300 : 300)
      key(' ')
      await wait(900)
      const lead = films()[by === 'old' ? 0 : 1]
      const other = films()[by === 'old' ? 1 : 0]
      const from = lead.currentTime
      const t0 = performance.now()
      setGang(true)
      await wait(50)
      // Up, and moving: not merely with nothing over it.
      const there = () => up() && !shown().paused && !(by === 'old' ? films()[1] : shown()).paused
      while (!there() && performance.now() - t0 < 12000) await wait(8)
      const took = performance.now() - t0
      // By the map, a while on; and only while it's up: under a still, a player
      // is waiting for the next stretch, and its clock says nothing.
      const w = watch()
      await wait(700)
      w.stop()
      const offs: number[] = []
      let apart = 0
      let covered = 0
      for (const x of w.seen) {
        const l = PLAIN.find((y) => y[0] <= x.tb && x.tb < y[1])
        if (x.heldA || x.heldB || !x.going || !l || x.ta >= l[3] || x.ta < l[2]) {
          covered++
          continue
        }
        offs.push(x.ta - (l[2] + x.tb - l[0]))
        apart = Math.max(apart, Math.abs(CUT.old.indexOf(x.a) - (l[2] + CUT.new.indexOf(x.b) - l[0])))
      }
      offs.sort((p, q) => p - q)
      const last = w.seen[w.seen.length - 1]
      joined.push(`${by} leads: ${Math.round(took)} ms, then ${offs.length ? offs[offs.length >> 1].toFixed(2) : '?'} apart by their clocks and ${apart} at most by the pictures while up (${covered} of ${w.seen.length} refreshes covered; ended at ${last?.b}/${last?.a}${last?.heldA ? '*' : ''}), leader ${Math.abs(lead.currentTime - from - (performance.now() - t0) / 1000) < 0.06 && !lead.paused ? 'untouched' : 'DISTURBED'}`)
      key(' ')
      await settled()
    }
    say(`gang ${rate}, back from independent: ${joined.join('; ')}`)
    setState('gang: stops')
    await goTo('new', 20)
    for (let i = 0; i < 24; i++) {
      if (i === 14) await goTo('new', 420)
      key(' ')
      await wait(420 + ((i * 137) % 700))
      key(' ')
      await settled()
      await check(`stop ${i + 1}`)
    }
    setState('gang: steps')
    await goTo('new', 66)
    for (let i = 0; i < 12; i++) {
      key('ArrowRight')
      await settled()
      await check(`step ${i + 1}`)
    }
    key('ArrowLeft'); key('ArrowLeft'); key('ArrowLeft'); key('ArrowLeft'); key('ArrowLeft')
    await settled()
    await check('five back at once')
    say(`gang ${rate}, stopped and stepped ${stops} times: ${bad.length ? `wrong ${bad.length}: ${bad.join('; ')}` : 'every one on the same picture'}`)
    setState('done')
  }

  /** Played through once: what of it was seen together. */
  const holds = async () => {
    const { cut, plain } = CLIPS[clip]
    const trace: string[] = []
    Object.assign(window, { __ffTrims: undefined, __ffTold: trace, __ffWithout: [] })
    setGang(true)
    setState(`holds: ${clip}, ${rate}, ${spares} further players`)
    await wait(300)
    await goTo('new', 0)
    await wait(700)
    trace.length = 0
    const w = watch()
    const t0 = performance.now()
    // What the engine itself says of the leader: frames due, and dropped.
    const q0 = films()[1].getVideoPlaybackQuality?.()
    key(' ')
    const end = cut.new.length - 6
    while (performance.now() < t0 + (end / fps) * 1000 + 6000 && films()[1].currentTime * fps < end) await wait(30)
    const q1 = films()[1].getVideoPlaybackQuality?.()
    if (twin.current?.isPlaying()) key(' ')
    w.stop()
    const silent = document.querySelectorAll('main video[data-silent]').length
    const seen = w.seen.map((x): Shown => ({ at: x.at, lead: cut.new.indexOf(x.b), other: cut.old.indexOf(x.a), live: x.going }))
    const from = Math.max(1, seen.findIndex((x) => x.lead > 0))
    const c = coverage(seen.slice(from - 1), plain)
    // Moving, nothing may be up but what goes with the leader about there.
    const by = Math.max(2, Math.round(fps / 12))
    const wrong = seen.filter((x) => x.live && x.lead >= 0 && !plain.some((l) => x.lead >= l[0] - by && x.lead < l[1] + by && x.other >= l[2] && x.other < l[3] && Math.abs(x.other - (x.lead - l[0] + l[2])) <= by))
    // The leader's own: the longest one of its pictures stayed, and frames missed.
    let was = 0
    let most = 0
    let missed = 0
    let gap = 0
    for (let i = from + 1; i < seen.length; i++) {
      gap = Math.max(gap, seen[i].at - seen[i - 1].at)
      if (seen[i].lead === seen[i - 1].lead) continue
      if (was) most = Math.max(most, seen[i].at - was)
      was = seen[i].at
      missed += Math.max(0, seen[i].lead - seen[i - 1].lead - 1)
    }
    say(`holds ${rate}, ${clip}, ${spares} further${silent ? `, ${silent} without sound` : ''}: ${said(c)}; wrong pictures ${wrong.length ? wrong.slice(0, 8).map((x) => `${x.lead}/${x.other}`).join(', ') : 'none'}; leader: a picture stayed ${Math.round(most)} ms at most, ${missed} frames not seen by the page, ${q0 && q1 ? `${q1.droppedVideoFrames - q0.droppedVideoFrames} of ${q1.totalVideoFrames - q0.totalVideoFrames} dropped by the player` : 'drops not told'}; page held up ${Math.round(gap)} ms at most; refreshes ${seen.length}`)
    say(`  ${trace.filter((x) => !/ for /.test(x)).map((x) => x.replace(/^\d+/, (m) => String(Number(m) - Math.round(t0)))).join(' | ')}`)
    await settled()
    const at = watch()
    await wait(100)
    at.stop()
    const x = at.seen[at.seen.length - 1]
    const m = match(makeLinks(plain, null), 'new', cut.new.indexOf(x.b))
    if (cut.old.indexOf(x.a) !== m.frame) say(`  stopped on ${x.b}/${x.a}: WRONG`)
  }

  /** What it costs: the film fetched, and frames dropped, while the Mac's own
   *  Activity Monitor is read for the rest. */
  const cost = async (fresh = false) => {
    const id = fresh ? `${Date.now().toString(36)}-${spares}` : ''
    const told = async () => {
      if (!id) return ''
      const c = await (await fetch(withBasePath(`/lab/cold/${id}/count`), { cache: 'no-store' })).json()
      return `the server sent ${c.asked} pieces, ${c.pieces} different, ${(c.bytes / 1e6).toFixed(0)} MB, ${c.playlists} playlists${c.again.length ? `; again, ms after the first: ${c.again.slice(-60).join(', ')}` : ''}`
    }
    const kind = fresh ? 'cold' : 'cost'
    Object.assign(window, { __ffTrims: undefined, __ffTold: [], __ffWithout: [] })
    setGang(true)
    setThere(false)
    setCold(id)
    setState(`${kind}: ${spares} further, nothing open`)
    await wait(4000)
    performance.setResourceTimingBufferSize(20000)
    performance.clearResourceTimings()
    setThere(true)
    const all = () => [...document.querySelectorAll<HTMLVideoElement>('main video')]
    for (let k = 0; k < 200 && !(all().length === 2 + spares && all().every((v) => v.readyState >= 3)); k++) await wait(50)
    setState(`${kind}: ${spares} further, open and still`)
    await wait(12000)
    const got = () => {
      const e = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter((x) => /\/(cuts|cold\/[^/]+)\/h.*\.(m4s|mp4)/.test(x.name))
      const mb = (n: number) => (n / 1e6).toFixed(1)
      const once = new Map(e.map((x) => [x.name, x.encodedBodySize]))
      const net = e.filter((x) => x.transferSize > x.encodedBodySize && x.encodedBodySize > 0)
      return `${e.length} asked for, ${once.size} different (${mb([...once.values()].reduce((a, b) => a + b, 0))} MB); ${net.length} came over the network (${mb(net.reduce((a, x) => a + x.transferSize, 0))} MB), the rest from what's kept`
    }
    const opened = fresh ? await told() : got()
    const passes: string[] = []
    const q0 = films().map((v) => v.getVideoPlaybackQuality?.())
    const end = CLIPS.hd.cut.new.length - 6
    for (let k = 0; k < 2; k++) {
      await goTo('new', 0)
      await wait(500)
      setState(`${kind}: ${spares} further, playing ${k + 1}`)
      const t0 = performance.now()
      key(' ')
      while (performance.now() < t0 + (end / fps) * 1000 + 6000 && films()[1].currentTime * fps < end) await wait(50)
      if (twin.current?.isPlaying()) key(' ')
      await settled()
      if (fresh) passes.push(`after playing ${k + 1}: ${await told()}`)
    }
    const q1 = films().map((v) => v.getVideoPlaybackQuality?.())
    const held = all().map((v) => (v.buffered.length ? v.buffered.end(v.buffered.length - 1) - v.buffered.start(0) : 0).toFixed(0))
    say(`${kind}, ${spares} further: opened: ${opened}; ${fresh ? passes.join('; ') : `after playing twice: ${got()}`}; leader dropped ${q0[1] && q1[1] ? q1[1].droppedVideoFrames - q0[1].droppedVideoFrames : '?'} of ${q0[1] && q1[1] ? q1[1].totalVideoFrames - q0[1].totalVideoFrames : '?'}; film held by each player, s: ${held.join(', ')}`)
    if (fresh) {
      setThere(false)
      await wait(300)
      setCold('')
      setThere(true)
    }
  }
  /** Stopped on every frame of the short shots; and the scene played. */
  const shorts = async () => {
    const { cut, plain } = CLIPS.tiny
    Object.assign(window, { __ffTrims: undefined, __ffTold: [], __ffWithout: [] })
    setState(`short shots, ${rate}: stopping on every frame`)
    const at = new Set<number>()
    for (const l of plain) if (l[1] - l[0] <= 8) for (let f = l[0] - 1; f <= l[1]; f++) at.add(f)
    const wrong: string[] = []
    for (const f of [...at].sort((a, b) => a - b)) {
      await goTo('new', f)
      await settled()
      const w = watch()
      await wait(60)
      w.stop()
      const x = w.seen[w.seen.length - 1]
      const l = plain.find((y) => f >= y[0] && f < y[1])
      const [n, o] = [cut.new.indexOf(x.b), cut.old.indexOf(x.a)]
      if (n !== f || (l && o !== f - l[0] + l[2])) wrong.push(`${f}: on ${n} with ${o}, not ${l ? f - l[0] + l[2] : 'any'}`)
    }
    say(`short shots ${rate}, ${spares} further: stopped on ${at.size} frames: ${wrong.length ? wrong.slice(0, 12).join('; ') : 'every one exact'}`)
    await holds()
  }
  /** Another tool and back, over and over: does every player let go? */
  const leaving = async () => {
    // Not held on to: that would keep the memory being looked at.
    const made: WeakRef<MediaSource>[] = []
    const w = window as unknown as Record<string, typeof MediaSource | undefined>
    const was: Record<string, typeof MediaSource> = {}
    for (const name of ['MediaSource', 'ManagedMediaSource']) {
      const Base = w[name]
      if (!Base) continue
      was[name] = Base
      w[name] = class extends Base {
        constructor() {
          super()
          made.push(new WeakRef(this))
        }
      }
    }
    let worst = 0
    let going = 0
    for (let k = 0; k < 30; k++) {
      setState(`leaving and coming back, ${spares} further, ${k + 1} of 30`)
      setThere(true)
      await wait(k % 3 === 2 ? 80 : 1500)
      const v = [...document.querySelectorAll<HTMLVideoElement>('main video')]
      if (k % 3 === 0) {
        key(' ')
        await wait(1200)
      }
      setThere(false)
      await wait(150)
      worst = Math.max(worst, made.filter((x) => (x.deref()?.readyState ?? 'closed') !== 'closed').length)
      going = Math.max(going, v.filter((x) => !x.paused || x.getAttribute('src')).length)
    }
    Object.assign(window, was)
    say(`left and come back 30 times, ${spares} further: ${made.length} players made; most still open after leaving: ${worst}; still playing or holding film: ${going}`)
    setState(`left, ${spares} further: nothing open`)
    await wait(20000)
    setThere(true)
    await wait(1500)
  }

  /** What a player leaves in memory, a part at a time: forty of each, then a
   *  rest, with the Mac's Activity Monitor read beside it. */
  const parts = async () => {
    setThere(false)
    const src = withBasePath('/lab/cuts/hold24/cut.m3u8')
    const main = document.querySelector('main')!
    const at = document.createElement('div')
    at.style.cssText = 'position:fixed;right:20px;top:120px;width:320px;height:180px'
    main.appendChild(at)
    const video = () => {
      const v = document.createElement('video')
      v.muted = true
      v.playsInline = true
      v.style.cssText = 'width:100%;height:100%'
      return v
    }
    const start = (v: HTMLVideoElement | null, more = {}) => {
      const h = new Hls({ maxBufferLength: 6, maxMaxBufferLength: 8, backBufferLength: 6, ...more })
      h.loadSource(src)
      if (v) h.attachMedia(v)
      return h
    }
    const drawn = async (v: HTMLVideoElement) => {
      for (let k = 0; k < 100 && v.readyState < 3; k++) await wait(20)
      await wait(120)
    }
    const kept = video()
    const canvas = async (give: boolean) => {
      const c = document.createElement('canvas')
      c.width = 1920
      c.height = 1080
      c.style.cssText = 'width:100%'
      at.appendChild(c)
      c.getContext('2d')?.drawImage(kept, 0, 0, 1920, 1080)
      await wait(60)
      if (give) c.width = c.height = 0
      c.remove()
    }
    const kinds: [string, () => Promise<unknown>][] = [
      ['nothing', async () => wait(300)],
      ['film loaded, no picture', async () => {
        const h = start(null)
        await wait(500)
        h.destroy()
      }],
      ['a player', async () => {
        const v = video()
        at.appendChild(v)
        const h = start(v)
        await drawn(v)
        h.destroy()
        v.remove()
      }],
      ['a player, no worker', async () => {
        const v = video()
        at.appendChild(v)
        const h = start(v, { enableWorker: false })
        await drawn(v)
        h.destroy()
        v.remove()
      }],
      ['a player never in the page', async () => {
        const v = video()
        const h = start(v)
        await drawn(v)
        h.destroy()
      }],
      ['a player that played', async () => {
        const v = video()
        at.appendChild(v)
        const h = start(v)
        await drawn(v)
        await v.play().catch(() => {})
        await wait(500)
        v.pause()
        h.destroy()
        v.remove()
      }],
      ['one element for all, new film each time', async () => {
        at.appendChild(kept)
        const h = start(kept)
        await drawn(kept)
        h.destroy()
      }],
      ['a canvas, dropped', async () => canvas(false)],
      ['a canvas, given back', async () => canvas(true)],
    ]
    for (const [name, make] of kinds) {
      const film = name.startsWith('a canvas') ? start(kept) : null
      if (film) {
        at.appendChild(kept)
        await drawn(kept)
      }
      for (let k = 0; k < 40; k++) {
        setState(`parts: ${name}, ${k + 1} of 40`)
        await make()
        await wait(30)
      }
      film?.destroy()
      setState(`parts, after: ${name}`)
      await wait(12000)
    }
    at.remove()
    setThere(true)
    await wait(1500)
  }

  /** The same, for ways of letting a player go: a bare one leaves about a
   *  picture's worth in Safari's engine on the Mac Studio, however it's made. */
  const ways = async () => {
    setThere(false)
    const at = document.createElement('div')
    at.style.cssText = 'position:fixed;right:20px;top:120px;width:320px;height:180px'
    document.querySelector('main')!.appendChild(at)
    const src = withBasePath('/lab/cuts/hold24/cut.m3u8')
    const small = await Promise.all(['init.mp4', 'seg_00.m4s'].map(async (n) => (await fetch(withBasePath(`/lab/cuts/qold24/${n}`))).arrayBuffer()))
    const idle = async (b: SourceBuffer) => {
      for (let k = 0; k < 100 && b.updating; k++) await wait(10)
    }
    type Made = { v: HTMLVideoElement; h: Hls; ms: MediaSource }
    const bufs = (m: Made) => (m.ms.readyState === 'closed' ? [] : Array.from(m.ms.sourceBuffers))
    const empty = async (m: Made) => {
      m.h.stopLoad()
      for (const b of bufs(m)) {
        await idle(b)
        b.remove(0, 1e6)
        await idle(b)
      }
    }
    const kinds: [string, (m: Made) => Promise<unknown>, object?][] = [
      ['as it is', async () => {}],
      ['film taken out first', async (m) => {
        await empty(m)
        await wait(80)
      }],
      ['film taken out, moved off it', async (m) => {
        await empty(m)
        m.v.currentTime = 20
        await wait(80)
      }],
      ['emptied before hls.js lets go', async (m) => {
        m.h.stopLoad()
        m.v.removeAttribute('src')
        m.v.load()
        await wait(80)
      }],
      ['buffers taken off first', async (m) => {
        m.h.stopLoad()
        for (const b of bufs(m)) {
          await idle(b)
          m.ms.removeSourceBuffer(b)
        }
        await wait(80)
      }],
      ['a small picture last', async (m) => {
        await empty(m)
        const b = bufs(m)[0]
        for (const x of small) {
          b.appendBuffer(x.slice(0))
          await idle(b)
        }
        m.v.currentTime = 0.5
        await wait(150)
      }],
      ['plain MediaSource', async () => {}, { preferManagedMediaSource: false }],
      ['nothing shown, hidden', async (m) => {
        m.v.style.display = 'none'
        await wait(80)
      }],
    ]
    const put = () => {
      const v = document.createElement('video')
      v.muted = true
      v.playsInline = true
      v.style.cssText = 'width:100%;height:100%'
      at.appendChild(v)
      return v
    }
    const drawn = async (v: HTMLVideoElement) => {
      for (let k = 0; k < 100 && v.readyState < 3; k++) await wait(20)
      await wait(120)
    }
    const rest = async (name: string) => {
      setState(`ways, after: ${name}`)
      await wait(12000)
    }
    for (const [name, go, more] of kinds) {
      let odd = 0
      for (let k = 0; k < 40; k++) {
        setState(`ways: ${name}, ${k + 1} of 40`)
        const v = put()
        const h = new Hls({ maxBufferLength: 6, maxMaxBufferLength: 8, backBufferLength: 6, ...more })
        const m = { v, h } as Made
        h.on(Hls.Events.MEDIA_ATTACHED, (_e, d) => {
          m.ms = d.mediaSource as MediaSource
        })
        h.loadSource(src)
        h.attachMedia(v)
        await drawn(v)
        await go(m).catch(() => odd++)
        if (name === 'a small picture last' && v.videoWidth >= 1000) odd++
        h.destroy()
        v.remove()
        await wait(30)
      }
      if (odd) say(`ways: ${name}: ${odd} of 40 didn't go as meant`)
      await rest(name)
    }
    if (document.createElement('video').canPlayType('application/vnd.apple.mpegurl')) {
      for (let k = 0; k < 40; k++) {
        setState(`ways: Safari's own, ${k + 1} of 40`)
        const v = put()
        v.src = src
        await drawn(v)
        v.removeAttribute('src')
        v.load()
        v.remove()
        await wait(30)
      }
      await rest("Safari's own")
    }
    at.remove()
    setThere(true)
    await wait(1500)
  }

  /** Everything, at every rate; and at 24 with parts of it left out. */
  const [queue, setQueue] = React.useState<string[]>([])
  const running = React.useRef('')
  React.useEffect(() => {
    const job = queue[0]
    if (!job || running.current === job) return
    // "24 passing": the Gang test; "holds 24 quick 2 #1": that, by itself.
    const words = job.split(' ')
    const runs = { holds, cost: () => cost(), cold: () => cost(true), short: shorts, leave: leaving, parts, ways }[words[0]]
    const hold = !!runs
    const [r, ...without] = hold ? words.slice(1) : words
    const film: Clip = hold ? (words[2] as Clip) : 'first'
    const more = hold ? Number(words[3]) : spares
    if (rate !== r || clip !== film || spares !== more) {
      const t = setTimeout(() => {
        setRate(r)
        setClip(film)
        setSpares(more)
      }, 0)
      return () => clearTimeout(t)
    }
    running.current = job
    void wait(1500)
      .then(() => (runs ? runs() : ganged(false, without, without.length > 0)))
      .then(() => {
        running.current = ''
        setQueue((q) => q.slice(1))
        if (queue.length === 1) setState('every one done')
      })
  })

  const all = async () => {
    for (const [name, text] of Object.entries(SCRIPTS)) await drive(name, text)
    await ganged(false)
    setState('all done')
  }
  const copy = () => {
    const ta = document.createElement('textarea')
    ta.value = kept.current.join('\n')
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
    setState('copied')
  }
  const button = 'h-7 rounded bg-white/20 px-3 text-xs text-white'
  return (
    <main className="fixed inset-0 z-40 overflow-auto bg-black p-5">
      <div className="flex flex-wrap items-center gap-2">
        {Object.keys(RATES).map((x) => (
          <button key={x} type="button" onClick={() => setRate(x)} className={`h-7 rounded px-2 text-xs ${x === rate ? 'bg-accent text-white' : 'bg-white/10 text-text-secondary'}`}>{x}</button>
        ))}
        <button type="button" onClick={() => setGang((g) => !g)} className={`h-7 rounded px-2 text-xs ${gang ? 'bg-accent text-white' : 'bg-white/10 text-text-secondary'}`}>Gang</button>
        <button type="button" className={button} onClick={() => void all()}>All</button>
        <button type="button" className={button} onClick={() => void ganged(false)}>Gang test</button>
        <button type="button" className={button} onClick={() => setQueue(['24', '23976', '5994'])}>Every Gang test</button>
        <button type="button" className={button} onClick={() => setQueue(['24', '23976', '5994'].flatMap((r) => (['quick', 'first'] as const).flatMap((f) => [3, 0, 4].map((n) => `holds ${r} ${f} ${n}`))))}>Holds</button>
        <button type="button" className={button} onClick={() => setQueue(['24', '23976', '5994'].map((r) => `short ${r} tiny 3`))}>Short shots</button>
        <button type="button" className={button} onClick={() => setQueue(['cost 24 hd 0', 'cost 24 hd 3', 'leave 24 hd 3'])}>Cost</button>
        <button type="button" className={button} onClick={() => setQueue(['leave 24 hd 0', 'leave 24 hd 3', 'leave 24 hd 0 #2', 'leave 24 hd 3 #2'])}>Leaving</button>
        <button type="button" className={button} onClick={() => setQueue(['cold 24 hd 0', 'cold 24 hd 3', 'cold 24 hd 3 #2', 'cold 24 hd 0 #2'])}>Cold</button>
        <button type="button" className={button} onClick={() => setQueue(['parts 24 hd 0'])}>Parts</button>
        <button type="button" className={button} onClick={() => setQueue(['ways 24 hd 0'])}>Ways</button>
        <button type="button" className={button} onClick={() => setClip((c) => (c === 'quick' ? 'first' : 'quick'))}>Cuts: {clip}</button>
        <button type="button" className={button} onClick={() => setSpares((n) => (n + 1) % 5)}>Further players: {spares}</button>
        <button type="button" className={button} onClick={() => setKeep((k) => (k === 'none' ? 'spares' : k === 'spares' ? 'earlier' : 'none'))}>Kept: {keep}</button>
        <button type="button" className={button} onClick={() => void ganged(true)}>Gang test, by speed</button>
        {Object.entries(SCRIPTS).map(([name, text]) => (
          <button key={name} type="button" className={button} onClick={() => void drive(name, text)}>{name}</button>
        ))}
        <button type="button" className={button} onClick={copy}>Copy</button>
      </div>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void drive('script', script)
        }}
      >
        <input value={script} onChange={(e) => setScript(e.target.value)} aria-label="Script" className="h-7 w-[900px] rounded bg-white/10 px-2 font-mono text-xs text-white" />
        <button type="submit" className={button}>Run</button>
      </form>
      <p className="mt-2 font-mono text-xs text-white">{state}</p>
      <div className="mt-3 w-[900px]">
        {there && <TwinPlayer key={`${rate} ${clip} ${spares} ${keep}`} ref={twin} from={sides.old} to={sides.new} gang={gang ? NO_MAP : null} links={gang ? CLIPS[clip].links : undefined} spares={spares} keep={keep} carried={keep === 'earlier'} stageHeight={90} />}
      </div>
      <div className="mt-3 max-w-[1500px] whitespace-pre-wrap break-words font-mono text-[12px] leading-5 text-white">{log.join('\n')}</div>
    </main>
  )
}
