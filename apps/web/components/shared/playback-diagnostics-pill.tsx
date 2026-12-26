'use client'

/**
 * The preview build's playback diagnostics (fork, #389 on the Mac Studio):
 * a small label in the bottom-left corner saying this is the preview, with
 * Copy and Clear. Only in a build made with NEXT_PUBLIC_PLAYBACK_DIAGNOSTICS=1;
 * every other build renders nothing, so the normal interface is unchanged.
 * If the label isn't there, the page isn't the preview.
 */
import * as React from 'react'
import Link from 'next/link'
import {
  clearPlaybackDiagnostics,
  PLAYBACK_DIAGNOSTICS,
  playbackDiagnosticsCount,
  playbackDiagnosticsText,
  subscribePlaybackDiagnostics,
} from '@/lib/playback-diagnostics'
import { playbackEngine, setPlaybackEngine, subscribePlaybackEngine } from '@/lib/playback-engine'

export function PlaybackDiagnosticsPill() {
  if (!PLAYBACK_DIAGNOSTICS) return null
  return <Pill />
}

/** Copies text where the async clipboard isn't offered (an http page, the Mac app). */
function copyText(text: string): boolean {
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  ta.remove()
  return ok
}

/** How a quick look ends in the Mac app: the new way, or the old early stop, to compare by eye. For the next one opened. */
function EndSwitch() {
  const [early, setEarly] = React.useState(() => {
    try {
      return window.localStorage.getItem('ff-end') === 'early'
    } catch {
      return false
    }
  })
  return (
    <button
      type="button"
      className="hover:underline"
      title="How a Quick Look ends. Used by the next one you open."
      onClick={() => {
        try {
          if (early) window.localStorage.removeItem('ff-end')
          else window.localStorage.setItem('ff-end', 'early')
        } catch {
          return
        }
        setEarly(!early)
      }}
    >
      {early ? 'Shot end: old' : 'Shot end: new'}
    </button>
  )
}

function Pill() {
  const count = React.useSyncExternalStore(subscribePlaybackDiagnostics, playbackDiagnosticsCount, () => 0)
  const [said, setSaid] = React.useState<string | null>(null)
  // The newest lines, to read here.
  const [open, setOpen] = React.useState(false)
  const engine = React.useSyncExternalStore(subscribePlaybackEngine, playbackEngine, () => 'current' as const)
  // The next engine, on a reload (a player picks its engine as it opens).
  const flip = () => {
    setPlaybackEngine(engine === 'current' ? 'previous' : engine === 'previous' ? 'safari' : 'current')
    window.location.reload()
  }
  const copy = () => {
    const text = playbackDiagnosticsText()
    const done = (ok: boolean) => {
      setSaid(ok ? 'Copied' : 'Copy failed')
      setTimeout(() => setSaid(null), 2000)
    }
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => done(true), () => done(copyText(text)))
    else done(copyText(text))
  }
  return (
    <>
    {open && (
      <pre key={count} className="pointer-events-none fixed bottom-10 left-2 z-[9999] max-h-[60vh] max-w-[96vw] overflow-hidden rounded-md border border-border bg-black/90 p-2 font-mono text-[11px] leading-4 text-white">
        {playbackDiagnosticsText().split('\n').slice(6).slice(-40).join('\n')}
      </pre>
    )}
    <div className="pointer-events-auto fixed bottom-2 left-2 z-[9999] flex items-center gap-2 rounded-md border border-border bg-bg-secondary/95 px-2 py-1 text-2xs text-text-secondary shadow">
      <span title={process.env.NEXT_PUBLIC_PREVIEW_LABEL}>Preview · playback diagnostics ({count})</span>
      <button type="button" className="hover:underline" onClick={flip} title="Reloads the page">
        {engine === 'current' ? 'Engine: new' : engine === 'safari' ? "Engine: Safari's own" : 'Engine: previous'}
      </button>
      <button type="button" className="text-accent hover:underline" onClick={copy}>
        {said ?? 'Copy'}
      </button>
      <EndSwitch />
      <button type="button" className="hover:underline" onClick={() => setOpen(!open)}>
        {open ? 'Hide' : 'Show'}
      </button>
      <Link href="/lab/shots" className="hover:underline">Shots</Link>
      <Link href="/lab/twin" className="hover:underline">Two players</Link>
      <Link href="/lab/memory" className="hover:underline">Memory</Link>
      <Link href="/lab/sound" className="hover:underline">Sound</Link>
      <button type="button" className="hover:underline" onClick={clearPlaybackDiagnostics}>
        Clear
      </button>
    </div>
    </>
  )
}
