'use client'

/**
 * Picture changes' two players (fork), on their own for the WebKit and Chrome
 * tests in CI: the real TwinPlayer and transport on two cuts of one film whose
 * every frame shows which picture it is (e2e/players/fixtures/cuts). Off
 * unless the app was built with NEXT_PUBLIC_PLAYER_HARNESS=1.
 *
 *   ?rate=24|23976|25|2997|5994   &gang=0: independent
 *   &quick=1: a quickly cut scene (fixtures/cuts/quick.py)   &spares=<n>
 *   &keep=spares|earlier: players kept from one visit to the next; &carried=1:
 *   the later cut's too, as the workspace does itself (#405)
 *   &tiny=1: shots of one to eight frames (fixtures/cuts/tiny.py)
 *
 * The cuts start at different timecodes. `window.__twin` is the player's
 * handle, `__twinGang(on)` the Gang switch, `__twinShown(on)` puts the player on
 * the page and takes it off again, as going to another tool does.
 */
import * as React from 'react'
import { notFound } from 'next/navigation'
import { NO_MAP, TwinPlayer, type Keep, type TwinHandle, type TwinSide } from '@/components/editorial/twin-player'
import type { Link } from '@/lib/twin-links'
import { streams } from '@/lib/kept-stream'
import { waitingNow } from '@/lib/video-pool'
import { linksFor, type Shot } from '@/lib/twin-coverage'
import quick from './quick.json'
import tiny from './tiny.json'

const RATES: Record<string, number> = { '23976': 24000 / 1001, '24': 24, '25': 25, '2997': 30000 / 1001, '5994': 60000 / 1001 }
const OLD = 86400
const NEW = 90100
const LINKS = (
  [
    [0, 72, 0, 72, 1],
    [72, 142, 80, 150, 1],
    [190, 290, 150, 250, 1],
    [290, 410, 290, 410, 1],
    [410, 460, 410, 440, 0],
    [460, 560, 440, 540, 1],
  ] as Link[]
).map(([a, b, c, d, w]): Link => [a + NEW, b + NEW, c + OLD, d + OLD, w])

const linksOf = (x: { old: number[][]; new: number[][] }) =>
  linksFor(x.old as Shot[], x.new as Shot[]).map(([a, b, c, d, w]): Link => [a + NEW, b + NEW, c + OLD, d + OLD, w])
/** Each pair of cuts: its folders' first letter, and what goes with what. */
const CLIPS = { first: { at: '', links: LINKS }, quick: { at: 'q', links: linksOf(quick) }, tiny: { at: 't', links: linksOf(tiny) } }

export default function TwinHarness() {
  if (process.env.NEXT_PUBLIC_PLAYER_HARNESS !== '1') notFound()
  return <Harness />
}

function Harness() {
  const [cfg, setCfg] = React.useState<{ rate: string; clip: keyof typeof CLIPS; spares?: number; keep?: Keep; carried?: boolean } | null>(null)
  const [gang, setGang] = React.useState(true)
  const [shown, setShown] = React.useState(true)
  const twin = React.useRef<TwinHandle>(null)
  React.useEffect(() => {
    const t = setTimeout(() => {
      const q = new URLSearchParams(window.location.search)
      setGang(q.get('gang') !== '0')
      setCfg({ rate: q.get('rate') ?? '24', clip: q.get('quick') === '1' ? 'quick' : q.get('tiny') === '1' ? 'tiny' : 'first', spares: q.get('spares') === null ? undefined : Number(q.get('spares')), keep: (q.get('keep') as Keep) ?? undefined, carried: q.get('carried') === '1' })
    }, 0)
    const w = window as unknown as { __twin?: () => TwinHandle | null; __twinGang?: (on: boolean) => void; __twinShown?: (on: boolean) => void; __twinClip?: (clip: keyof typeof CLIPS) => void; __twinPool?: () => unknown }
    w.__twin = () => twin.current
    w.__twinGang = setGang
    w.__twinShown = setShown
    // Another pair of cuts; and what the pool has done and holds.
    w.__twinClip = (clip) => setCfg((c) => c && { ...c, clip })
    w.__twinPool = () => ({ ...streams, waiting: waitingNow() })
    return () => clearTimeout(t)
  }, [])
  const sides = React.useMemo(() => {
    if (!cfg) return null
    const side = (cut: 'old' | 'new'): TwinSide => ({
      assetId: '', versionId: null, label: cut === 'old' ? 'Earlier cut' : 'Later cut', fps: RATES[cfg.rate] ?? 24,
      startFrame: cut === 'old' ? OLD : NEW, frameOffset: 0, src: `/harness/cuts/${CLIPS[cfg.clip].at}${cut}${cfg.rate}/cut.m3u8`,
    })
    return { old: side('old'), new: side('new') }
  }, [cfg])
  if (!sides || !cfg || !shown) return null
  return (
    <div className="p-4">
      <TwinPlayer ref={twin} from={sides.old} to={sides.new} gang={gang ? NO_MAP : null} links={gang ? CLIPS[cfg.clip].links : undefined} spares={cfg.spares} keep={cfg.keep} carried={cfg.carried} />
    </div>
  )
}
