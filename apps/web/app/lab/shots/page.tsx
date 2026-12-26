'use client'

/**
 * The shot lab (preview builds only): does a frame of a neighbouring shot
 * ever show when a shot is clicked, played or looked at quickly? The clip's
 * every frame carries its own number, and the picture is read each time the
 * screen refreshes, from the click until the shot has stopped. Shots start on
 * and around the stream's segment edges, one frame long and longer, in a
 * player just opened and in one that's been used. The app's own player, shot
 * playing and quick look are what's tested. Nothing from a film or an account.
 */
import * as React from 'react'
import { notFound } from 'next/navigation'
import { MarkPlayer, type MarkPlayerHandle } from '@/components/editorial/mark-player'
import { ShotPreview } from '@/components/editorial/shot-preview'
import { withBasePath } from '@/lib/base-path'
import { playSection } from '@/lib/play-section'
import { setPlaybackEngine } from '@/lib/playback-engine'
import { playheadKey, writePlayhead } from '@/lib/playhead'

const RATES: Record<string, { num: number; den: number }> = {
  r24: { num: 24, den: 1 },
  r23976: { num: 24000, den: 1001 },
  r25: { num: 25, den: 1 },
  r5994: { num: 60000, den: 1001 },
}
const HOW = ['between shots', 'click', 'double-click', 'opened after it', 'rapid', 'quick look', 'quick look, next', 'last frames', 'replays'] as const
type How = (typeof HOW)[number]
const LENGTHS = [1, 2, 3, 7, 13, 26]
const SHOTS = 36
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Where a shot starts: on a segment's first frame, its last, the one after, or anywhere. */
function shotAt(i: number, seg: number): { a: number; b: number } {
  const edge = seg * (1 + ((i * 2 + (i >> 2)) % 4))
  const a = [edge, edge - 1, edge + 1, 13 + ((i * 53) % (seg * 4))][i % 4]
  return { a, b: a + LENGTHS[(i * 5 + (i >> 2)) % LENGTHS.length] }
}

/** Refreshes seen and the longest wait for one, in the run: a covered window is slowed right down, and its results mean nothing. */
const pace = { n: 0, last: 0, ms: 0, worst: 0 }

/** Reads the picture's own number at every refresh. 0: nothing there yet. */
function watchPicture(find: () => HTMLVideoElement | null, covered: () => boolean) {
  const c = document.createElement('canvas')
  c.width = 384
  c.height = 64
  const g = c.getContext('2d', { willReadFrequently: true })
  const seen: { n: number; at: number }[] = []
  let on = true
  const look = () => {
    if (!on) return
    requestAnimationFrame(look)
    const now = performance.now()
    if (pace.last) {
      pace.n++
      pace.ms += now - pace.last
      pace.worst = Math.max(pace.worst, now - pace.last)
    }
    pace.last = now
    const v = find()
    if (!g || !v || v.readyState < 2) return
    let n = 0
    if (!covered()) {
      g.drawImage(v, 0, 0, 384, 64)
      const px = g.getImageData(0, 24, 384, 1).data
      for (let b = 0; b < 12; b++) if (px[Math.floor((b + 0.5) * 32) * 4] > 128) n |= 1 << b
    }
    if (seen[seen.length - 1]?.n !== n) seen.push({ n, at: Math.round(performance.now()) })
  }
  requestAnimationFrame(look)
  return {
    seen,
    stop: () => {
      on = false
      pace.last = 0
    },
  }
}

interface Result {
  shot: string
  /** Pictures of another shot: [number, ms after the click]. */
  flashes: number[][]
  /** Black after the shot had begun to show, and between the click and then (ms). */
  black: number
  blackFirst: number
  /** ms from the click to the shot's first picture; -1 never. */
  first: number
  /** The first of the shot's frames shown, and the last. */
  from: number
  to: number
  ok: boolean
  /** What the player was doing, when the shot began on a later frame of its own. */
  how?: string
}

/** What the player does from now on: its events and the frames it reports, in ms and frames. */
function watchPlayer(v: HTMLVideoElement, fps: number, old: number) {
  const buffered = () => [...Array(v.buffered.length).keys()].map((i) => `${(v.buffered.start(i) * fps).toFixed(1)}-${(v.buffered.end(i) * fps).toFixed(1)}`).join(',')
  const t0 = performance.now()
  const log = [`from ${old} at ${(v.currentTime * fps).toFixed(2)} ${v.videoWidth}px [${buffered()}]`]
  const say = (x: string) => {
    if (log.length < 24) log.push(`${Math.round(performance.now() - t0)} ${x}`)
  }
  const note = (e: Event) => say(`${e.type} ${(v.currentTime * fps).toFixed(3)}${e.type === 'seeked' ? ` [${buffered()}]` : ''}`)
  const kinds = ['seeking', 'seeked', 'play', 'playing', 'pause', 'waiting', 'resize']
  for (const k of kinds) v.addEventListener(k, note)
  let on = true
  const f = v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (n: number, m: { mediaTime: number }) => void) => number }
  const frame = (_n: number, m: { mediaTime: number }) => {
    if (!on) return
    say(`frame ${(m.mediaTime * fps).toFixed(2)}`)
    f.requestVideoFrameCallback?.(frame)
  }
  f.requestVideoFrameCallback?.(frame)
  return () => {
    on = false
    for (const k of kinds) v.removeEventListener(k, note)
    return log.join('; ')
  }
}

/** What was seen, held against the shot. `old`: on screen before the click. */
function judge(seen: { n: number; at: number }[], old: number, a: number, b: number, t0: number, played: boolean, moving = false): Result {
  const flashes: number[][] = []
  let begun = false
  let black = 0
  let first = -1
  let from = -1
  let to = -1
  let blackFirst = 0
  // Playing as it's clicked: the film's own next frames, until the shot shows.
  let was = old
  seen.forEach(({ n, at }, i) => {
    const inside = n >= a && n < b
    if (inside) {
      if (!begun) {
        begun = true
        first = at - t0
        from = n
      }
      to = n
    } else if (n === 0) {
      if (begun) black++
      else if (old > 0) blackFirst += (seen[i + 1]?.at ?? at) - at
    } else if (!begun && moving && n >= was && n <= was + 6) was = n
    else if (begun || n !== old) flashes.push([n, at - t0])
  })
  const end = seen[seen.length - 1]?.n ?? -1
  return { shot: `${a}-${b - 1}`, flashes, black, blackFirst, first, from, to, ok: !flashes.length && !black && !blackFirst && from === a && end === (played ? b - 1 : a) }
}

export default function ShotLab() {
  if (process.env.NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS !== '1') notFound()
  return <Lab />
}

function Lab() {
  const [rate, setRate] = React.useState('r24')
  const [engine, setEngine] = React.useState<'current' | 'previous' | 'safari'>('current')
  const [round, setRound] = React.useState(0)
  const [look, setLook] = React.useState<{ i: number; a: number; b: number } | null>(null)
  const [state, setState] = React.useState('ready')
  const [log, setLog] = React.useState<string[]>([])
  const player = React.useRef<MarkPlayerHandle>(null)
  const copyText = React.useRef<string[]>([])
  const r = RATES[rate]
  const fps = r.num / r.den
  const src = withBasePath(`/lab/${rate}/master.m3u8`)

  // How long each of the last frames stays up, for the two ways a quick look
  // can end; and what size the picture is on a first play and its replays.
  const timed = async (how: 'last frames' | 'replays') => {
    setPlaybackEngine(engine)
    const seg = Math.round(fps) * 2
    const secs = (f: number) => (f * r.den) / r.num
    const find = () => document.querySelector<HTMLVideoElement>('[role="dialog"] video')
    const covered = () => Number((find()?.nextElementSibling as HTMLElement | null)?.style.opacity || 0) > 0.5
    const space = () => find()?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    const kept = ['ff:vfx-preview-muted', 'ff:quick-look-quality', 'ff-end'].map((k) => [k, localStorage.getItem(k)] as const)
    localStorage.setItem('ff:vfx-preview-muted', '1')
    const mid = (x: number[]) => [...x].sort((a, b) => a - b)[x.length >> 1] ?? -1
    const say = (line: string) => {
      copyText.current.push(line)
      setLog((l) => [...l, line])
    }
    let key = 0
    try {
      for (const way of how === 'last frames' ? ['ride', 'early'] : ['best', '32', 'auto']) {
        localStorage.setItem(how === 'last frames' ? 'ff-end' : 'ff:quick-look-quality', way)
        const holds: number[][] = [[], [], [], [], []]
        const outside: string[] = []
        const ends: string[] = []
        const sizes: string[] = []
        let rested = 0
        let plays = 0
        Object.assign(pace, { n: 0, last: 0, ms: 0, worst: 0 })
        for (let i = 0; i < (how === 'last frames' ? 6 : 3); i++) {
          const a = [seg, seg - 20, 2 * seg + 7, 3 * seg - 30, 70, 2 * seg - 1][i]
          const b = a + 36
          setState(`${how} ${way}: ${i + 1}`)
          for (let play = 0; play < 4; play++) {
            const heights: number[] = []
            const w = watchPicture(find, covered)
            const look = setInterval(() => {
              const v = find()
              if (v && !covered() && v.readyState >= 2 && heights[heights.length - 1] !== v.videoHeight) heights.push(v.videoHeight)
            }, 8)
            const t0 = performance.now()
            if (play) space()
            else setLook({ i: 1000 + key++, a, b })
            await wait((play ? 700 : 1500) + secs(36) * 1000)
            clearInterval(look)
            w.stop()
            plays++
            if (play) w.seen.splice(0, Math.max(0, w.seen.findIndex((x) => x.n === 0)))
            const seen = w.seen.filter((x) => x.n > 0)
            seen.forEach((x, k) => {
              if (x.n < a || x.n >= b) outside.push(`frame ${x.n} for ${a}-${b - 1}, play ${play + 1}, ${Math.round(x.at - t0)} ms`)
              const from = b - 1 - x.n
              if (from >= 1 && from <= 5 && seen[k + 1]) holds[from - 1].push(seen[k + 1].at - x.at)
            })
            if (seen[seen.length - 1]?.n === b - 1) rested++
            const e = (window as unknown as { __ffEnds?: { how: string; asked: number; took: number | null }[] }).__ffEnds?.slice(-1)[0]
            if (e) ends.push(`${e.how[0]}${e.asked}/${e.took}`)
            sizes.push(`${play ? 'replay' : 'first'} ${heights.join('>')} (${Math.round((seen[0]?.at ?? t0) - t0)} ms)`)
          }
          setLook(null)
          await wait(150)
        }
        const pacing = `${Math.round((pace.n * 1000) / (pace.ms || 1))} refreshes/s, longest gap ${Math.round(pace.worst)} ms`
        if (how === 'last frames') {
          say(`${how} ${rate} ${way}: ${plays} plays, one frame = ${Math.round(secs(1) * 1000)} ms. On screen, ms (middle, longest): ${[5, 4, 3, 2, 1].map((n) => `-${n}: ${Math.round(mid(holds[n - 1]))}, ${Math.round(Math.max(-1, ...holds[n - 1]))}`).join(' | ')}. Rested on the last frame ${rested}/${plays}. Outside the shot: ${outside.length ? outside.join(',') : 'none'}. ${pacing}`)
          say(`  paused at/took, frames into the last: ${ends.join(' ')}`)
        } else say(`${how} ${rate} ${way}: picture height, then ms to the first picture: ${sizes.join(' | ')}. ${pacing}`)
      }
    } finally {
      for (const [k, v] of kept) if (v === null) localStorage.removeItem(k)
        else localStorage.setItem(k, v)
    }
    setState('done')
  }

  const run = async (how: How) => {
    if (how === 'last frames' || how === 'replays') return timed(how)
    setPlaybackEngine(engine)
    const seg = Math.round(fps) * 2
    const results: Result[] = []
    Object.assign(pace, { n: 0, last: 0, ms: 0, worst: 0 })
    const secs = (f: number) => (f * r.den) / r.num
    let used = ''
    // Quick looks play without sound here, so none is refused; put back after.
    const muted = localStorage.getItem('ff:vfx-preview-muted')
    localStorage.setItem('ff:vfx-preview-muted', '1')
    try {
      for (let i = 0; i < SHOTS; i++) {
        setState(`${how}: ${i + 1} of ${SHOTS}`)
        const { a, b } = shotAt(i, seg)
        const played = how !== 'click'
        if (how === 'quick look' || how === 'quick look, next') {
          const next = how === 'quick look, next'
          const find = () => document.querySelector<HTMLVideoElement>('[role="dialog"] video')
          const covered = () => Number((find()?.nextElementSibling as HTMLElement | null)?.style.opacity || 0) > 0.5
          const w = watchPicture(find, covered)
          const t0 = Math.round(performance.now())
          setLook({ i: next ? 0 : i + 1, a, b })
          await wait(1600 + secs(b - a) * 1000)
          w.stop()
          used = find()?.dataset.engine ?? '?'
          if (next) {
            // The same quick look, moved on to another shot: what was on
            // screen before the cover came down is the last one's.
            const covered0 = w.seen.findIndex((x) => x.n === 0)
            if (covered0 > 0) w.seen.splice(0, covered0)
            results.push(judge(w.seen, -1, a, b, t0, true))
            if (i === SHOTS - 1) setLook(null)
            continue
          }
          results.push(judge(w.seen, 0, a, b, t0, true))
          setLook(null)
          await wait(120)
          continue
        }
        // A player just opened, for two of every three.
        // Opened after it: at a place in the segment after the shot, as the
        // remembered place does, and double-clicked as soon as there's a
        // picture, so the shot's own segment isn't loaded and the next one is
        // (what used to leave the next segment's first frame on screen).
        const behind = how === 'opened after it'
        const place = behind ? (Math.floor(a / seg) + 1) * seg + 5 : 0
        if (behind || (how !== 'between shots' && i % 3 !== 2) || (how === 'between shots' && i === 0)) {
          writePlayhead(playheadKey('lab', 'lab'), secs(place + 0.5), fps)
          setRound((n) => n + 1)
          await wait(behind ? 40 : 700)
        }
        const until = performance.now() + 8000
        while (((player.current?.video()?.readyState ?? 0) < 2 || player.current?.video()?.seeking) && performance.now() < until) await wait(behind ? 5 : 30)
        const v = player.current?.video()
        if (!v) continue
        v.muted = true
        used = v.dataset.engine ?? '?'
        const w = watchPicture(() => player.current?.video() ?? null, () => false)
        // Another shot playing as this one's double-clicked, as when jumping
        // from one to the next: far from it, or the one just before.
        const between = how === 'between shots'
        if (between) {
          const s = shotAt(i + 5, seg)
          const from = i % 2 ? s.a : Math.max(0, a - 14)
          playSection(v, (t) => player.current?.seek(t), secs(from), secs(from + 40), fps)
          const go = performance.now() + 1500
          while ((v.paused || v.seeking) && performance.now() < go) await wait(10)
          await wait(250 + (i % 4) * 60)
        }
        await wait(between ? 0 : 80)
        const old = w.seen[w.seen.length - 1]?.n ?? 0
        w.seen.length = 0
        const t0 = Math.round(performance.now())
        const seek = (t: number) => player.current?.seek(t)
        const told = watchPlayer(v, fps, old)
        if (how === 'rapid') {
          // Two other shots first, one after another; the last is the one asked for.
          // Neither with frames of its own in this one: its pictures would be
          // taken for this shot's (47-72 after 48-48 read as starting late).
          for (let k of [i + 7, i + 13]) {
            while (shotAt(k, seg).a < b + 1 && shotAt(k, seg).b > a - 1) k++
            const s = shotAt(k, seg)
            playSection(v, seek, secs(s.a), secs(s.b), fps)
            await wait(70)
          }
          w.seen.length = 0
        }
        if (how === 'click') player.current?.seek(secs(a + 0.5))
        else playSection(v, seek, secs(a), secs(b), fps)
        await wait(900 + (played ? secs(b - a) * 1000 : 0))
        w.stop()
        const doing = told()
        const pictures = w.seen.slice(0, 8).map((x) => `${x.n}@${x.at - t0}`).join(',')
        let was = old
        if (how === 'rapid') {
          // Pictures of the shots clicked before may still be arriving.
          const begun = w.seen.findIndex((x) => x.n >= a && x.n < b)
          if (begun > 0) w.seen.splice(0, begun)
          was = -1
        }
        const res = judge(w.seen, was, a, b, t0, played, between)
        if (!res.ok) res.how = `shot ${i}, ${i % 3 !== 2 ? 'just opened' : 'used'}; pictures ${pictures}; ${doing}`
        results.push(res)
      }
    } finally {
      if (muted === null) localStorage.removeItem('ff:vfx-preview-muted')
      else localStorage.setItem('ff:vfx-preview-muted', muted)
    }
    const firsts = results.map((x) => x.first).filter((x) => x >= 0).sort((x, y) => x - y)
    const bad = results.filter((x) => !x.ok)
    const line = `${how} ${rate} ${engine} (${used}): ${results.length} shots, flash ${results.filter((x) => x.flashes.length).length}, black ${results.filter((x) => x.black).length}, black at the start ${results.filter((x) => x.blackFirst).length}, not right ${bad.length}, first picture ${firsts[firsts.length >> 1] ?? -1} ms (worst ${firsts[firsts.length - 1] ?? -1}), ${Math.round((pace.n * 1000) / (pace.ms || 1))} refreshes/s (longest gap ${Math.round(pace.worst)} ms)`
    const detail = bad.map((x) => `${x.shot}: ${x.from}>${x.to}${x.flashes.length ? ` flash ${x.flashes.map((y) => y.join('@')).join(',')}` : ''}${x.black ? ` black ${x.black}` : ''}${x.blackFirst ? ` black first ${x.blackFirst} ms` : ''}${x.how ? `\n    ${x.how}` : ''}`).join('\n  ')
    copyText.current.push(line + (detail ? `\n  ${detail}` : ''))
    setLog((l) => [...l, line, ...(detail ? [`  ${detail}`] : [])])
    setState('done')
  }

  // Only the ways a shot is begun in a player, three times over.
  const starts = async () => {
    for (let k = 0; k < 3; k++) for (const how of ['click', 'double-click', 'rapid'] as const) await run(how)
    setState('all done')
  }

  const all = async () => {
    for (const how of HOW) await run(how)
    setState('all done')
  }
  const copy = () => {
    const ta = document.createElement('textarea')
    ta.value = copyText.current.join('\n')
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
    setState('copied')
  }
  const pick = <T extends string>(options: readonly T[], now: T, set: (x: T) => void) =>
    options.map((x) => (
      <button key={x} type="button" onClick={() => set(x)} className={`h-7 rounded px-2 text-xs ${x === now ? 'bg-accent text-white' : 'bg-white/10 text-text-secondary'}`}>
        {x}
      </button>
    ))
  const button = 'h-7 rounded bg-white/20 px-3 text-xs text-white'
  return (
    <main className="fixed inset-0 z-40 overflow-auto bg-black p-5">
      <div className="flex items-center gap-2">
        {pick(['r24', 'r23976', 'r25', 'r5994'] as const, rate as 'r24', setRate)}
        <span className="w-3" />
        {pick(['current', 'previous', 'safari'] as const, engine, setEngine)}
        <span className="w-3" />
        <button type="button" className={button} onClick={() => void all()}>All</button>
        {HOW.map((how) => (
          <button key={how} type="button" className={button} onClick={() => void run(how)}>{how}</button>
        ))}
        <button type="button" className={button} onClick={() => void starts()}>Starts</button>
        <button type="button" className={button} onClick={copy}>Copy</button>
      </div>
      <p className="mt-2 font-mono text-xs text-white">{state}</p>
      <div className="mt-3 w-[600px]">
        <MarkPlayer
          key={`${rate}-${engine}-${round}`}
          ref={player}
          assetId="lab"
          versionId="lab"
          src={src}
          remember
          fps={fps}
          tc={(t) => String(Math.floor(t * fps + 1e-6))}
          marks={{ in: null, out: null }}
          onMarks={() => {}}
          noMarks
          ranges={[]}
          picked={null}
          onPick={() => {}}
        />
      </div>
      <div className="mt-3 max-w-[1300px] whitespace-pre-wrap break-words font-mono text-[13px] leading-5 text-white">{log.join('\n')}</div>
      {look && (
        <ShotPreview
          key={look.i}
          assetId=""
          versionId={undefined}
          src={src}
          fps={fps}
          shot={{ key: `${look.i}-${look.a}`, title: `Frames ${look.a} to ${look.b - 1}`, start: (look.a + 0.5) / fps, end: look.b / fps, frames: look.b - look.a }}
          onClose={() => setLook(null)}
        />
      )}
    </main>
  )
}
