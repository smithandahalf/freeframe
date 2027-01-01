'use client'

/**
 * The music itself on the cue sheet (fork): each piece of music's Temp (the
 * compressed or WIP file in the cut) and Master (the final, once received),
 * uploaded here or linked. Every use of the music, in every cut, shares
 * them. Play plays it in the page (one at a time); the arrow downloads it,
 * or opens a link.
 */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Download, ExternalLink, Link2, Pause, Play, Plus, Trash2, Upload } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useSongPlaying, type SongPreview } from './song-preview'
import { putFile } from '@/lib/music-match'

type Audition = {song?: SongPreview; start: (slot: MusicSlot, file: MusicFile) => void}
export type MusicSlot = 'temp' | 'master'
export interface MusicFile {
  name: string
  size?: number | null
  type?: string
  at?: string | null
  by?: string
  link?: string | null
}
export interface MusicFiles {
  temp?: MusicFile
  master?: MusicFile
  history?: { slot: MusicSlot; name: string; at?: string | null; link?: string | null }[]
}

const LABEL: Record<MusicSlot, string> = { temp: 'Temp', master: 'Master' }

// One piece of music plays at a time, across the sheet.
let player: HTMLAudioElement | null = null
let playingKey: string | null = null
let libraryRequest = 0
export function stopLibraryMusic() {
  libraryRequest++
  player?.pause()
  if (playingKey) {
    playingKey = null
    notify()
  }
}
const listeners = new Set<() => void>()
function notify() {
  for (const l of listeners) l()
}
function usePlaying(key: string) {
  return React.useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => playingKey === key,
    () => false,
  )
}

async function fileUrl(assetId: string, source: string, slot: MusicSlot, download = false) {
  const q = new URLSearchParams({ source_name: source, slot, ...(download ? { download: 'true' } : {}) })
  return api.get<{ url: string; link: boolean }>(`/assets/${assetId}/cue-sheet/music-file?${q}`)
}

function size(n?: number | null) {
  if (!n) return ''
  return n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`
}

function Slot({
  assetId,
  source,
  slot,
  file,
  canEdit,
  onChanged,
  audition,
}: {
  audition?: Audition
  assetId: string
  source: string
  slot: MusicSlot
  file?: MusicFile
  canEdit: boolean
  onChanged: () => void
}) {
  const key = `${source}\u0000${slot}`
  const libraryPlaying = usePlaying(key)
  const songPlaying = useSongPlaying(audition?.song?.slot === slot ? audition.song : undefined)
  const playing = audition ? songPlaying : libraryPlaying
  const [busy, setBusy] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [link, setLink] = React.useState('')
  const [open, setOpen] = React.useState(false)
  const input = React.useRef<HTMLInputElement>(null)

  const play = async () => {
    if (audition && file && !file.link) {
      stopLibraryMusic()
      audition.start(slot, file)
      return
    }
    const token = ++libraryRequest
    if (playing && player) {
      player.pause()
      playingKey = null
      notify()
      return
    }
    try {
      const { url, link: isLink } = await fileUrl(assetId, source, slot)
      if (token !== libraryRequest) return
      if (isLink) {
        window.open(url, '_blank', 'noopener')
        return
      }
      player?.pause()
      player = player ?? new Audio()
      player.src = url
      player.onended = () => {
        playingKey = null
        notify()
      }
      playingKey = key
      notify()
      await player.play()
    } catch {
      if (token !== libraryRequest) return
      playingKey = null
      notify()
      setError("Couldn't play it")
    }
  }
  const download = async () => {
    try {
      const { url } = await fileUrl(assetId, source, slot, true)
      window.open(url, '_blank', 'noopener')
    } catch {
      setError("Couldn't get it")
    }
  }
  const upload = async (f: File) => {
    setError(null)
    setBusy('0%')
    try {
      const start = await api.post<{ upload_url: string; key: string }>(`/assets/${assetId}/cue-sheet/music-file/upload`, {
        source_name: source,
        slot,
        file_name: f.name,
        content_type: f.type || 'application/octet-stream',
        file_size: f.size,
      })
      await putFile(start.upload_url, f, (p) => setBusy(`${Math.round(p * 100)}%`))
      await api.put(`/assets/${assetId}/cue-sheet/music-file`, {
        source_name: source,
        slot,
        key: start.key,
        name: f.name,
        size: f.size,
        type: f.type,
      })
      onChanged()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Upload failed')
    } finally {
      setBusy(null)
    }
  }
  const saveLink = async () => {
    const url = link.trim()
    if (!url) return
    setError(null)
    setBusy('…')
    try {
      await api.put(`/assets/${assetId}/cue-sheet/music-file`, { source_name: source, slot, url })
      setLink('')
      setOpen(false)
      onChanged()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't save the link")
    } finally {
      setBusy(null)
    }
  }
  const remove = async () => {
    setBusy('…')
    try {
      await api.delete(`/assets/${assetId}/cue-sheet/music-file?${new URLSearchParams({ source_name: source, slot })}`)
      setOpen(false)
      onChanged()
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex min-w-0 items-center gap-1">
      <input
        ref={input}
        type="file"
        accept="audio/*,video/*,.wav,.aif,.aiff,.mp3,.m4a,.flac,.zip"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          setOpen(false)
          if (f) void upload(f)
        }}
      />
      {file ? (
        <>
          <button
            type="button"
            onClick={() => void play()}
            title={file.link ? `Open the ${LABEL[slot].toLowerCase()} link: ${file.link}` : `${playing?"Pause":"Play"} full ${LABEL[slot].toLowerCase()} track · ${file.name}`}
            className={cn(
              'inline-flex min-w-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px]',
              slot === 'master' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-sky-500/15 text-sky-300',
            )}
          >
            {file.link ? <ExternalLink className="h-3 w-3 shrink-0" /> : playing ? <Pause className="h-3 w-3 shrink-0" /> : <Play className="h-3 w-3 shrink-0" />}
            <span className="font-medium">{LABEL[slot]}</span>
            <span className="truncate opacity-80">{file.name}</span>
          </button>
          {!file.link && (
            <button type="button" onClick={() => void download()} title={`Download ${file.name}${file.size ? ` (${size(file.size)})` : ''}`} className="rounded p-0.5 text-text-tertiary hover:text-text-primary">
              <Download className="h-3 w-3" />
            </button>
          )}
        </>
      ) : null}
      {canEdit && (
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger asChild>
            <button
              type="button"
              disabled={!!busy}
              title={file ? `Replace or remove the ${LABEL[slot].toLowerCase()}` : `Add the ${LABEL[slot].toLowerCase()}`}
              className={cn(
                'inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-[11px] text-text-tertiary hover:bg-bg-hover hover:text-text-primary',
                file && 'opacity-60',
              )}
            >
              {busy ?? (file ? '⋯' : (
                <>
                  <Plus className="h-3 w-3" /> {LABEL[slot]}
                </>
              ))}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content sideOffset={4} align="start" className="z-50 w-72 rounded-lg border border-border bg-bg-elevated p-2 text-sm shadow-xl">
              <button
                type="button"
                onClick={() => input.current?.click()}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-text-secondary hover:bg-bg-hover hover:text-text-primary"
              >
                <Upload className="h-4 w-4" /> Upload a file to the server
              </button>
              <div className="mt-1 flex items-center gap-1 px-1">
                <Link2 className="h-4 w-4 shrink-0 text-text-tertiary" />
                <input
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void saveLink()
                  }}
                  placeholder="Or paste a link (Dropbox, Drive…)"
                  className="h-7 min-w-0 flex-1 rounded border border-border bg-bg-tertiary px-2 text-xs text-text-primary focus:border-accent focus:outline-none"
                />
                <button type="button" onClick={() => void saveLink()} disabled={!link.trim()} className="rounded px-2 py-1 text-xs text-accent disabled:opacity-40">
                  Save
                </button>
              </div>
              {file && (
                <button
                  type="button"
                  onClick={() => void remove()}
                  className="mt-1 flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-red-400 hover:bg-red-400/10"
                >
                  <Trash2 className="h-4 w-4" /> Remove (kept in its history)
                </button>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
      {error && <span className="text-[10px] text-status-error">{error}</span>}
    </div>
  )
}

export function MusicFilesCell({
  assetId,
  source,
  files,
  canEdit,
  onChanged,
  audition,
}: {
  audition?: Audition
  assetId: string
  source: string
  files?: MusicFiles
  canEdit: boolean
  onChanged: () => void
}) {
  if (!canEdit && !files?.temp && !files?.master) return <span className="px-2 text-xs text-text-tertiary">—</span>
  return (
    <div className="flex flex-col gap-0.5 px-1 py-1">
      {(['temp', 'master'] as const).map((s) => (
        <Slot key={s} assetId={assetId} source={source} slot={s} audition={audition} file={files?.[s]} canEdit={canEdit} onChanged={onChanged} />
      ))}
    </div>
  )
}
