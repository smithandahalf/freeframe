'use client'

/**
 * The players, on their own, for the WebKit tests in CI (fork): Safari's
 * engine, which the Mac app runs on, against a test video. Off unless the
 * app was built with NEXT_PUBLIC_PLAYER_HARNESS=1, so it never ships live.
 */
import * as React from 'react'
import { notFound } from 'next/navigation'
import { ShotPreview } from '@/components/editorial/shot-preview'
import { MarkPlayer, type MarkPlayerHandle } from '@/components/editorial/mark-player'

const SRC = '/harness/clip.m3u8'

export default function PlayerHarness() {
  if (process.env.NEXT_PUBLIC_PLAYER_HARNESS !== '1') notFound()
  return <Which />
}

function Which() {
  const tools = React.useSyncExternalStore(() => () => {}, () => window.location.search.includes('tools'), () => null)
  return tools === null ? null : tools ? <Tools /> : <Harness />
}

/**
 * Two tools on one film (fork), as switching between them does it: one
 * player taken down, another put up, the place kept by the Universal
 * Playhead. `?tools`. `window.__tool(name)` switches (null: neither);
 * `window.__teardown` is what the video said each time its stream had been
 * taken off.
 */
function Tools() {
  const [tool, setTool] = React.useState<string | null>(null)
  const ref = React.useRef<MarkPlayerHandle>(null)
  React.useEffect(() => {
    const w = window as unknown as Record<string, unknown>
    w.__tool = setTool
    w.__player = () => ref.current
    w.__teardown = []
  }, [])
  return (
    <div data-testid="tools" data-tool={tool ?? ''} className="max-w-xl p-6">
      {tool && <Tool key={tool} player={ref} />}
    </div>
  )
}

function Tool({ player }: { player: React.RefObject<MarkPlayerHandle | null> }) {
  React.useEffect(() => {
    const v = player.current?.video()
    return () => {
      const list = (window as unknown as { __teardown?: string[] }).__teardown
      if (v) list?.push(`rs${v.readyState} ${v.paused ? 'paused' : 'playing'} ${v.currentTime.toFixed(3)}`)
    }
  }, [player])
  return (
    <MarkPlayer
      ref={player}
      remember
      assetId="harness"
      versionId="tools"
      src="/harness/frames.m3u8"
      fps={24000 / 1001}
      tc={(t) => t.toFixed(3)}
      marks={{ in: null, out: null }}
      onMarks={() => {}}
      noMarks
      ranges={[]}
      picked={null}
      onPick={() => {}}
    />
  )
}

function Harness() {
  const [look, setLook] = React.useState(false)
  const [shot, setShot] = React.useState<'a' | 'b'>('a')
  const mark = React.useRef<MarkPlayerHandle>(null)
  const framesRef = React.useRef<MarkPlayerHandle>(null)
  React.useEffect(() => {
    ;(window as unknown as { __frames?: () => MarkPlayerHandle | null }).__frames = () => framesRef.current
  }, [])
  const [state, setState] = React.useState({ t: 0, paused: true })
  React.useEffect(() => {
    const id = window.setInterval(() => {
      const v = document.querySelector<HTMLVideoElement>('[data-testid="mark"] video')
      if (v) setState({ t: v.currentTime, paused: v.paused })
    }, 100)
    return () => window.clearInterval(id)
  }, [])
  return (
    <div className="min-h-screen bg-bg-primary p-6 text-text-primary">
      <button type="button" data-testid="open-quick-look" onClick={() => setLook(true)} className="rounded bg-accent px-3 py-1.5 text-white">
        Quick look
      </button>
      <div data-testid="mark" className="mt-4 max-w-xl">
        <MarkPlayer
          remember={false}
          ref={mark}
          assetId=""
          versionId={undefined}
          src={SRC}
          fps={24}
          tc={(t) => t.toFixed(2)}
          marks={{ in: null, out: null }}
          onMarks={() => {}}
          noMarks
          ranges={[]}
          picked={null}
          onPick={() => {}}
        />
        <p data-testid="mark-state">{state.paused ? 'paused' : 'playing'} {state.t.toFixed(2)}</p>
      </div>
      {/* Universal playhead (fork): a 23.976 clip whose every frame shows its
          own number in binary, remembered like a film's cut. */}
      <div data-testid="frames" className="mt-4 max-w-xl">
        <MarkPlayer
          ref={framesRef}
          remember
          assetId="harness"
          versionId="frames"
          src="/harness/frames.m3u8"
          fps={24000 / 1001}
          tc={(t) => t.toFixed(3)}
          marks={{ in: null, out: null }}
          onMarks={() => {}}
          noMarks
          ranges={[]}
          picked={null}
          onPick={() => {}}
        />
      </div>
      {look && (
        <ShotPreview
          assetId=""
          versionId={undefined}
          src={SRC}
          fps={24}
          shot={shot === 'a' ? { key: 'a', title: 'Shot A', start: 4, end: 8 } : { key: 'b', title: 'Shot B', start: 1, end: 3 }}
          onNext={() => setShot('b')}
          onPrev={() => setShot('a')}
          onClose={() => setLook(false)}
        />
      )}
    </div>
  )
}
