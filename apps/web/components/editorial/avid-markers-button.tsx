'use client'

/**
 * Avid markers (fork): one marker file for the cut, with any of open
 * comments, VFX shots, ADR lines and picture changes, to import into the
 * sequence (Tools › Markers, right-click › Import Markers).
 */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Bookmark, Loader2 } from 'lucide-react'
import { downloadAuthed } from '@/lib/tracker-export'

const KINDS = [
  { key: 'comments', label: 'Open comments', color: 'bg-red-500' },
  { key: 'vfx', label: 'VFX shots', color: 'bg-cyan-400' },
  { key: 'adr', label: 'ADR lines', color: 'bg-yellow-400' },
  { key: 'changes', label: 'Changes from the last cut', color: 'bg-fuchsia-500' },
  { key: 'conform', label: 'Conform check issues', color: 'bg-green-500' },
] as const

export function AvidMarkersButton({ assetId, name }: { assetId: string; name?: string }) {
  const [picked, setPickedState] = React.useState<string[]>(['comments', 'vfx', 'adr', 'changes'])
  const [track, setTrackState] = React.useState('V1')
  // Remembered in this browser.
  React.useEffect(() => {
    const t = setTimeout(() => {
      try {
        const k = window.localStorage.getItem('ff-avid-markers')
        if (k) setPickedState(k.split(',').filter(Boolean))
        const tr = window.localStorage.getItem('ff-avid-markers-track')
        if (tr) setTrackState(tr)
      } catch {
        // not kept
      }
    }, 0)
    return () => clearTimeout(t)
  }, [])
  const keep = (k: string, v: string) => {
    try {
      window.localStorage.setItem(k, v)
    } catch {
      // not kept
    }
  }
  const setPicked = (v: string[]) => {
    setPickedState(v)
    keep('ff-avid-markers', v.join(','))
  }
  const setTrack = (v: string) => {
    setTrackState(v)
    keep('ff-avid-markers-track', v)
  }
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const go = async () => {
    setBusy(true)
    setError(null)
    try {
      const q = new URLSearchParams({ kinds: picked.join(','), track })
      await downloadAuthed(`/assets/${assetId}/avid-markers?${q}`, `${name || 'cut'} markers.txt`)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't make the markers")
    } finally {
      setBusy(false)
    }
  }
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          title="A marker file for Media Composer"
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-bg-secondary px-2.5 text-xs font-medium text-text-secondary hover:bg-bg-hover hover:text-text-primary"
        >
          <Bookmark className="h-3.5 w-3.5" /> Avid markers
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-72 rounded-xl border border-border bg-bg-elevated p-3 shadow-xl">
          <p className="mb-2 text-xs text-text-secondary">
            Markers on the cut’s own timecode. In Media Composer: Tools › Markers, right-click › Import Markers.
          </p>
          {KINDS.map((k) => (
            <label key={k.key} className="flex cursor-pointer items-center gap-2 py-1 text-sm text-text-primary">
              <input
                type="checkbox"
                checked={picked.includes(k.key)}
                onChange={(e) => setPicked(e.target.checked ? [...picked, k.key] : picked.filter((x) => x !== k.key))}
                className="accent-[var(--accent)]"
              />
              <span className={`h-2.5 w-2.5 rounded-sm ${k.color}`} />
              {k.label}
            </label>
          ))}
          <label className="mt-2 flex items-center gap-2 text-xs text-text-secondary">
            On track
            <input
              value={track}
              onChange={(e) => setTrack(e.target.value.toUpperCase().slice(0, 3))}
              className="w-14 rounded-md border border-border bg-bg-secondary px-1.5 py-1 font-mono text-xs text-text-primary"
            />
            <span className="text-text-tertiary">(V1 is in every sequence)</span>
          </label>
          {error && <p className="mt-2 text-xs text-status-error">{error}</p>}
          <button
            type="button"
            onClick={() => void go()}
            disabled={busy || !picked.length || !/^[VA][1-9]\d?$/.test(track)}
            className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Download marker file
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
