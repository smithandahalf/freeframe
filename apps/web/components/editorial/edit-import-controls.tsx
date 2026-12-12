'use client'

/**
 * Import an AAF onto a video, and choose which of its tracks are music and
 * which carry the VFX labels (fork). Shared by the viewer's Cues tab and the
 * full cue sheet page.
 */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import { FileUp, Loader2, SlidersHorizontal } from 'lucide-react'
import { mutate as globalMutate } from 'swr'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/lib/api'
import { chooseTracks, importAaf, type CueSheet, type EditImportSummary } from '@/lib/cue-sheet'
import { cn } from '@/lib/utils'

/** The cue sheet and the VFX list both come from the import: refresh both. */
function refreshEditorial(assetId: string) {
  void globalMutate(`/assets/${assetId}/cue-sheet`)
  void globalMutate(`/assets/${assetId}/vfx`)
}

export function ImportAafButton({
  assetId,
  hasImport,
  onDone,
  size = 'sm',
}: {
  assetId: string
  hasImport: boolean
  onDone: (sheet: CueSheet) => void
  size?: 'sm' | 'md'
}) {
  const input = React.useRef<HTMLInputElement>(null)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [note, setNote] = React.useState<string | null>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".aaf"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          setBusy(true)
          setError(null)
          setNote(null)
          try {
            const res = await importAaf(assetId, file)
            onDone(res)
            refreshEditorial(assetId)
            void globalMutate((k) => typeof k === 'string' && k.includes('/edit-history'))
            if (hasImport) {
              setNote(
                (res as CueSheet & { replaced?: boolean }).replaced
                  ? 'Replaced the AAF for this version (no new cut in the history).'
                  : 'Added as a new cut in the history.',
              )
              setTimeout(() => setNote(null), 6000)
            }
          } catch (err) {
            setError(err instanceof ApiError ? err.message : "Couldn't read that AAF")
          } finally {
            setBusy(false)
          }
        }}
      />
      <Button
        variant={hasImport ? 'secondary' : 'primary'}
        size={size}
        disabled={busy}
        onClick={() => input.current?.click()}
        title={
          hasImport
            ? 'A corrected AAF for this version replaces the current one; after uploading a new version, it becomes a new cut in the history'
            : 'An AAF exported from Avid for this cut (File › Export › AAF, link to media)'
        }
      >
        {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <FileUp className="mr-1.5 h-3.5 w-3.5" />}
        {busy ? 'Reading…' : hasImport ? 'Import new AAF' : 'Import AAF'}
      </Button>
      {error && <span className="text-xs text-status-error">{error}</span>}
      {note && <span className="text-xs text-text-tertiary">{note}</span>}
    </>
  )
}

export function TrackPicker({
  assetId,
  imp,
  onDone,
}: {
  assetId: string
  imp: EditImportSummary
  onDone: (sheet: CueSheet) => void
}) {
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const music = imp.tracks.filter((t) => t.music).map((t) => t.name)
  const vfx = imp.tracks.filter((t) => t.vfx).map((t) => t.name)

  async function save(nextMusic: string[], nextVfx: string[]) {
    setBusy(true)
    setError(null)
    try {
      onDone(await chooseTracks(assetId, nextMusic, nextVfx))
      refreshEditorial(assetId)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't change the tracks")
    } finally {
      setBusy(false)
    }
  }

  const toggle = (list: string[], name: string) =>
    list.includes(name) ? list.filter((n) => n !== name) : [...list, name]

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button variant="secondary" size="sm" title="Choose the music tracks and the VFX label track">
          <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
          Tracks
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 max-h-[70vh] w-72 overflow-y-auto rounded-xl border border-white/10 bg-[#1a1a1f] p-3 shadow-2xl"
        >
          <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-text-tertiary">Music tracks</p>
          <TrackList
            tracks={imp.tracks.filter((t) => t.kind === 'sound')}
            chosen={music}
            disabled={busy}
            onToggle={(name) => save(toggle(music, name), vfx)}
          />
          <p className="mb-2 mt-3 text-[11px] font-medium uppercase tracking-wider text-text-tertiary">VFX labels (SubCaps)</p>
          <TrackList
            tracks={imp.tracks.filter((t) => t.kind === 'picture')}
            chosen={vfx}
            disabled={busy}
            onToggle={(name) => save(music, toggle(vfx, name))}
          />
          {error && <p className="mt-3 text-xs text-status-error">{error}</p>}
          <p className="mt-3 text-[11px] text-text-tertiary">
            Muted tracks and switched-off clips are always left out. Your choice is kept for the next import.
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function TrackList({
  tracks,
  chosen,
  disabled,
  onToggle,
}: {
  tracks: EditImportSummary['tracks']
  chosen: string[]
  disabled: boolean
  onToggle: (name: string) => void
}) {
  if (tracks.length === 0) return <p className="text-xs text-text-tertiary">None in this AAF.</p>
  return (
    <ul className="space-y-0.5">
      {tracks.map((t) => (
        <li key={t.name}>
          <label
            className={cn(
              'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-white/5',
              t.muted && 'opacity-50',
            )}
          >
            <input
              type="checkbox"
              className="accent-[var(--accent)]"
              checked={chosen.includes(t.name)}
              disabled={disabled || t.muted}
              onChange={() => onToggle(t.name)}
            />
            <span className="flex-1 truncate text-text-primary">{t.name}</span>
            <span className="text-xs text-text-tertiary">{t.muted ? 'muted' : `${t.clips}`}</span>
          </label>
        </li>
      ))}
    </ul>
  )
}
