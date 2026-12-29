'use client'

import { useEffect, useEffectEvent, useRef, useState } from 'react'

// Keep the budget across decoder replacements. A successful lease alone
// doesn't mean the playlist or media is readable.
export function PlaybackRetry({ message, failure, retry, automatic = false }: {
  message?: string | null
  failure?: string | null
  retry: () => void
  automatic?: boolean
}) {
  const [attempts, setAttempts] = useState(0)
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(0)
  const last = useRef(0)
  const again = useEffectEvent(retry)
  const failed = !!(message || failure)
  useEffect(() => {
    if (!automatic) return
    if (!failed) {
      if (!attempts) return
      const reset = window.setTimeout(() => setAttempts(0), 30000)
      return () => window.clearTimeout(reset)
    }
    if (attempts >= 3) return
    const timer = window.setTimeout(() => {
      setAttempts(n => n + 1)
      again()
    }, [2500, 6000, 15000][attempts])
    return () => window.clearTimeout(timer)
  }, [automatic, failed, attempts])
  if (!failed) return null
  // Never include server messages, cut identifiers, URLs or cookies.
  const stage = message ? 'Access request' : failure?.startsWith('Playlist') ? 'Playlist'
    : failure?.startsWith('Segment') ? 'Media segment' : 'Video playback'
  const report = [stage, 'Automatic retries ' + attempts, 'Manual retries ' + manual].join(' · ')
  return (
    <div role="status" className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 overflow-auto bg-black/85 p-2 text-center text-sm text-white">
      <p>{message || 'Could not load the picture.'}</p>
      <button type="button" className="rounded-lg bg-white/15 px-3 py-1.5 hover:bg-white/25"
        onClick={event => {
          event.stopPropagation()
          if (Date.now() - last.current < 1000) return
          last.current = Date.now()
          setManual(n => n + 1)
          retry()
        }}>Retry playback</button>
      <details className="text-xs text-white/75">
        <summary className="cursor-pointer">Playback health</summary>
        <p>{report}</p>
        {navigator.clipboard && <button type="button" className="underline" onClick={async () => {
          try { await navigator.clipboard.writeText(report); setCopied(true) } catch { setCopied(false) }
        }}>{copied ? 'Copied' : 'Copy report'}</button>}
      </details>
    </div>
  )
}
