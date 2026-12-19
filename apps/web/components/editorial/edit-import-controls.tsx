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
import { api, ApiError } from '@/lib/api'
import { chooseTracks, importAafInBackground, type CueSheet, type EditImportSummary } from '@/lib/cue-sheet'
import { cancelImport, finished, forgetImport, importJob, refreshAfterImport, trackImport, type ImportJob } from '@/lib/import-jobs'
import { followedHere } from '@/components/editorial/import-watcher'
import { cn } from '@/lib/utils'

/** The cue sheet and the VFX list both come from the import: refresh both. */
function refreshEditorial(assetId: string) {
  void globalMutate(`/assets/${assetId}/cue-sheet`)
  void globalMutate(`/assets/${assetId}/vfx`)
}

type StackVersion = {
  id: string
  version_number: number
  processing_status?: string
  files?: { original_filename?: string | null }[]
}

// An AAF waits for its video (fork): picture sync needs the whole file.
const NOT_READY = "This video is still uploading or processing. Import its AAF once it's ready."
const notReady = (v?: StackVersion) => v?.processing_status === 'uploading' || v?.processing_status === 'processing'

function stem(name: string) {
  return name
    .replace(/\.aaf$/i, '')
    .replace(/(\.exported)?(\.\d+)?$/i, '')
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .toLowerCase()
}

function versionName(v: StackVersion) {
  return v.files?.find((f) => f.original_filename)?.original_filename ?? ''
}

/** The video an AAF most likely goes with: same name, else the newest. */
export function guessVersion(fileName: string, versions: StackVersion[]): string | undefined {
  if (!versions.length) return undefined
  const s = stem(fileName)
  const same = versions.find((v) => versionName(v) && stem(versionName(v)) === s)
  if (same) return same.id
  return [...versions].sort((a, b) => b.version_number - a.version_number)[0].id
}

export function ImportAafButton({
  assetId,
  hasImport,
  onDone,
  size = 'sm',
  versionId,
  label,
}: {
  assetId: string
  hasImport: boolean
  onDone: (sheet: CueSheet) => void
  size?: 'sm' | 'md'
  /** The video in the stack the AAF goes with (fork): an older cut's,
   *  importing its AAF again, asks nothing. */
  versionId?: string
  label?: string
}) {
  const input = React.useRef<HTMLInputElement>(null)
  const [busy, setBusy] = React.useState(false)
  // How much of the AAF has gone up (0-1); at 1 the server is reading it.
  const [progress, setProgress] = React.useState(0)
  const abort = React.useRef<AbortController | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [note, setNote] = React.useState<string | null>(null)
  // One AAF per video (fork): which one this goes with, asked when the
  // stack has more than one.
  const [pending, setPending] = React.useState<{ file: File; versions: StackVersion[]; pick: string } | null>(null)

  // The import running on the server (fork): read and saved after the
  // upload, so the page can be left; lib/import-jobs follows it anywhere.
  const [job, setJob] = React.useState<{ id: string; versions: StackVersion[] } | null>(null)
  const latest = React.useRef({ onDone, hasImport })
  React.useEffect(() => {
    latest.current = { onDone, hasImport }
  })
  React.useEffect(() => {
    if (!job) return
    followedHere.add(job.id)
    let stop = false
    const poll = async () => {
      let j: ImportJob
      try {
        j = await importJob(job.id)
      } catch {
        return
      }
      if (stop || !finished(j.state)) return
      stop = true
      forgetImport(job.id)
      refreshAfterImport(assetId)
      setBusy(false)
      setJob(null)
      if (j.state === 'failed') {
        setError(j.error || "Couldn't read that AAF")
        return
      }
      if (j.state === 'cancelled') {
        setNote('Import cancelled.')
        setTimeout(() => setNote(null), 5000)
        return
      }
      try {
        latest.current.onDone(await api.get<CueSheet>(`/assets/${assetId}/cue-sheet`))
      } catch {
        // the trackers refresh anyway
      }
      void globalMutate(`/assets/${assetId}/picture-sync`)
      if (j.older) {
        setNote(`Saved as v${j.older.version_number ?? '?'}'s AAF, an older cut. The current cut is unchanged.`)
      } else {
        // Let the Tracks picker open, to check which tracks are read.
        setTimeout(() => window.dispatchEvent(new CustomEvent('ff:aaf-imported', { detail: assetId })), 300)
        const newest = [...job.versions].sort((x, y) => y.version_number - x.version_number)[0]
        if (latest.current.hasImport) {
          setNote(
            j.replaced
              ? `Replaced the AAF for ${newest ? `v${newest.version_number}` : 'this version'}. Picture sync is being checked.`
              : 'Added as a new cut in the history. Picture sync is being checked.',
          )
        }
      }
      setTimeout(() => setNote(null), 8000)
    }
    void poll()
    const id = window.setInterval(() => void poll(), 2000)
    return () => {
      stop = true
      window.clearInterval(id)
      // Left the page: the watcher says when it's in.
      followedHere.delete(job.id)
    }
  }, [job, assetId])

  async function send(file: File, versionId?: string, versions: StackVersion[] = []) {
    setBusy(true)
    setProgress(0)
    setError(null)
    setNote(null)
    setPending(null)
    const ctrl = new AbortController()
    abort.current = ctrl
    try {
      const res = await importAafInBackground(assetId, file, versionId, {
        onProgress: setProgress,
        signal: ctrl.signal,
      })
      trackImport({ job: res.job, assetId, file: file.name, at: Date.now() })
      setProgress(1)
      setJob({ id: res.job, versions })
    } catch (err) {
      setBusy(false)
      if (err instanceof DOMException && err.name === 'AbortError') {
        setNote('Import cancelled.')
        setTimeout(() => setNote(null), 5000)
      } else {
        setError(err instanceof ApiError ? err.message : "Couldn't send that AAF")
      }
    } finally {
      abort.current = null
    }
  }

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
          if (versionId) {
            await send(file, versionId, [])
            return
          }
          let versions: StackVersion[] = []
          try {
            versions = await api.get<StackVersion[]>(`/assets/${assetId}/versions`)
          } catch {
            versions = []
          }
          if (versions.length > 1) {
            const ready = versions.filter((v) => !notReady(v))
            if (!ready.length) {
              setError(NOT_READY)
              return
            }
            const guess = guessVersion(file.name, versions)
            const pick = guess && ready.some((v) => v.id === guess) ? guess : ready[0].id
            setPending({ file, versions, pick })
            return
          }
          if (notReady(versions[0])) {
            setError(NOT_READY)
            return
          }
          await send(file, undefined, versions)
        }}
      />
      {pending ? (
        <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-text-secondary">
          <span>Goes with</span>
          <select
            aria-label="Video this AAF goes with"
            value={pending.pick}
            onChange={(e) => setPending({ ...pending, pick: e.target.value })}
            className="max-w-[18rem] rounded border border-border bg-bg-tertiary px-2 py-1 text-xs text-text-primary"
          >
            {[...pending.versions]
              .sort((a, b) => b.version_number - a.version_number)
              .map((v, i) => (
                <option key={v.id} value={v.id} disabled={notReady(v)}>
                  {[
                    `v${v.version_number}`,
                    versionName(v),
                    i === 0 ? '(newest, current cut)' : '',
                    notReady(v) ? '(still processing)' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </option>
              ))}
          </select>
          <Button size="sm" onClick={() => void send(pending.file, pending.pick, pending.versions)}>
            Import
          </Button>
          <button type="button" onClick={() => setPending(null)} className="hover:text-text-primary">
            Cancel
          </button>
        </span>
      ) : busy ? (
        <span className="inline-flex items-center gap-2 text-xs text-text-secondary" aria-live="polite">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {progress < 1 ? (
            <>
              <span>Uploading AAF</span>
              <span
                className="h-1.5 w-28 overflow-hidden rounded-full bg-bg-tertiary"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress * 100)}
              >
                <span className="block h-full bg-accent transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
              </span>
              <span className="tabular-nums">{Math.round(progress * 100)}%</span>
            </>
          ) : (
            <span title="It's read on the server: you can leave this page, and you'll be told when it's in.">
              Reading the AAF… <span className="text-text-tertiary">you can leave this page</span>
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              if (job) void cancelImport(job.id).catch(() => {})
              else abort.current?.abort()
            }}
            className="rounded px-1.5 py-0.5 hover:bg-bg-hover hover:text-text-primary"
          >
            Cancel
          </button>
        </span>
      ) : (
        <Button
          variant={hasImport ? 'secondary' : 'primary'}
          size={size}
          disabled={busy}
          onClick={() => input.current?.click()}
          title={
            hasImport
              ? 'One AAF per video: you choose which video in the stack it goes with, and it replaces that video\'s AAF'
              : 'An AAF exported from Avid for this cut (File › Export › AAF, link to media)'
          }
        >
          {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <FileUp className="mr-1.5 h-3.5 w-3.5" />}
          {busy ? 'Reading…' : label ?? (hasImport ? 'Import new AAF' : 'Import AAF')}
        </Button>
      )}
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
