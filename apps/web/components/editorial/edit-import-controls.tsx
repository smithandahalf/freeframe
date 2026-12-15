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
            // Let the Tracks picker open, to check which tracks are read.
            setTimeout(() => window.dispatchEvent(new CustomEvent('ff:aaf-imported', { detail: assetId })), 300)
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
  // Opens by itself right after an AAF is imported, to check the tracks.
  const [open, setOpen] = React.useState(false)
  React.useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail === assetId) setOpen(true)
    }
    window.addEventListener('ff:aaf-imported', on)
    return () => window.removeEventListener('ff:aaf-imported', on)
  }, [assetId])
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const music = imp.tracks.filter((t) => t.music).map((t) => t.name)
  const vfx = imp.tracks.filter((t) => t.vfx).map((t) => t.name)
  const pictures = imp.tracks.filter((t) => t.kind === 'picture')
  const pull = pictures.filter((t) => t.pull ?? !t.vfx).map((t) => t.name)

  async function save(next: { music?: string[]; vfx?: string[]; pull?: string[] }) {
    setBusy(true)
    setError(null)
    try {
      onDone(await chooseTracks(assetId, next.music ?? music, next.vfx ?? vfx, next.pull ?? pull))
      refreshEditorial(assetId)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't change the tracks")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button variant="secondary" size="sm" title="Choose the music tracks, the VFX label track and the picture for pulls">
          <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
          Tracks
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 max-h-[75vh] w-80 overflow-y-auto rounded-xl border border-white/10 bg-[#1a1a1f] p-3 shadow-2xl"
        >
          <TrackList
            title="Music tracks"
            tracks={imp.tracks.filter((t) => t.kind === 'sound')}
            chosen={music}
            disabled={busy}
            onChange={(names) => save({ music: names })}
          />
          <TrackList
            title="VFX labels (SubCaps)"
            tracks={pictures}
            chosen={vfx}
            disabled={busy}
            onChange={(names) => save({ vfx: names })}
          />
          <TrackList
            title="Picture for pulls"
            hint="The video tracks VFX pulls look under each label for (the topmost clip wins)."
            tracks={pictures.filter((t) => !t.vfx)}
            empty={
              pictures.length
                ? 'Only the label track is in this AAF. To make pulls, export the AAF with your picture tracks (V1 and up) as well.'
                : undefined
            }
            chosen={pull}
            disabled={busy}
            onChange={(names) => save({ pull: names })}
          />
          {error && <p className="mt-3 text-xs text-status-error">{error}</p>}
          <p className="mt-3 text-[11px] text-text-tertiary">
            Shift-drag across tracks to tick or untick several. Muted tracks and switched-off clips are always left out. Your choice is kept for the next import.
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Tracks to tick: click one, Shift-drag across several (they all take the
 *  state of the first), or All / None. Saved once, when the drag ends. */
function TrackList({
  title,
  hint,
  empty,
  tracks,
  chosen,
  disabled,
  onChange,
}: {
  title: string
  hint?: string
  /** Said when there are no tracks to pick. */
  empty?: string
  tracks: EditImportSummary['tracks']
  chosen: string[]
  disabled: boolean
  onChange: (names: string[]) => void
}) {
  const [draft, setDraft] = React.useState<Set<string> | null>(null)
  const drag = React.useRef<{ on: boolean; names: Set<string> } | null>(null)
  const shown = draft ?? new Set(chosen)
  const usable = tracks.filter((t) => !t.muted)

  React.useEffect(() => {
    const end = () => {
      const d = drag.current
      if (!d) return
      drag.current = null
      setDraft(null)
      onChange(Array.from(d.names))
    }
    window.addEventListener('pointerup', end)
    return () => window.removeEventListener('pointerup', end)
  }, [onChange])

  const paint = (name: string) => {
    const d = drag.current
    if (!d) return
    if (d.on) d.names.add(name)
    else d.names.delete(name)
    setDraft(new Set(d.names))
  }

  return (
    <div className="mb-3">
      <div className="mb-1.5 flex items-center gap-2">
        <p className="flex-1 text-[11px] font-medium uppercase tracking-wider text-text-tertiary">{title}</p>
        {usable.length > 1 && (
          <>
            <button type="button" disabled={disabled} className="text-[11px] text-accent hover:underline" onClick={() => onChange(usable.map((t) => t.name))}>
              All
            </button>
            <button type="button" disabled={disabled} className="text-[11px] text-accent hover:underline" onClick={() => onChange([])}>
              None
            </button>
          </>
        )}
      </div>
      {hint && <p className="mb-1.5 text-[11px] text-text-tertiary">{hint}</p>}
      {tracks.length === 0 ? (
        <p className="text-xs text-text-tertiary">{empty ?? 'None in this AAF.'}</p>
      ) : (
        <ul className="select-none space-y-0.5">
          {tracks.map((t) => (
            <li key={t.name}>
              <div
                role="checkbox"
                aria-checked={shown.has(t.name)}
                tabIndex={0}
                onPointerDown={(e) => {
                  if (disabled || t.muted) return
                  e.preventDefault()
                  const on = !shown.has(t.name)
                  if (e.shiftKey) {
                    drag.current = { on, names: new Set(chosen) }
                    paint(t.name)
                  } else {
                    onChange(on ? [...chosen, t.name] : chosen.filter((n) => n !== t.name))
                  }
                }}
                onPointerEnter={() => drag.current && !t.muted && paint(t.name)}
                onKeyDown={(e) => {
                  if ((e.key === ' ' || e.key === 'Enter') && !disabled && !t.muted) {
                    e.preventDefault()
                    onChange(shown.has(t.name) ? chosen.filter((n) => n !== t.name) : [...chosen, t.name])
                  }
                }}
                className={cn(
                  'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-white/5',
                  t.muted && 'cursor-default opacity-50',
                  draft && 'cursor-ns-resize',
                )}
              >
                <span
                  className={cn(
                    'flex h-3.5 w-3.5 items-center justify-center rounded-sm border',
                    shown.has(t.name) ? 'border-accent bg-accent text-black' : 'border-white/30',
                  )}
                >
                  {shown.has(t.name) && <svg viewBox="0 0 12 12" className="h-2.5 w-2.5"><path d="M2 6l3 3 5-6" fill="none" stroke="currentColor" strokeWidth="2" /></svg>}
                </span>
                <span className="flex-1 truncate text-text-primary">{t.name}</span>
                <span className="text-xs text-text-tertiary">{t.muted ? 'muted' : `${t.clips}`}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
