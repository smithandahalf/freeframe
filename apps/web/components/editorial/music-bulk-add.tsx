'use client'

/**
 * Add many music files at once (fork): drop the composer's tracks and the
 * needle drops, the same files brought into Avid, and each finds its music
 * by name. Check the matches, change any, then upload them as temps (or
 * masters). Used by the cue sheet and by My music library.
 */
import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { AlertTriangle, Check, FolderOpen, Loader2, Music, Upload, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { addBulkRows, bulkConflicts, BULK_NEW as NEW, BULK_SKIP as SKIP, type BulkRow } from '@/lib/music-match'
import { collectDataTransfer, collectInputFiles } from '@/lib/upload-folder-walk'
import type { MusicSlot } from '@/components/editorial/music-files'

export interface BulkTarget {
  id: string
  label: string
  /** Other names it goes by (the AAF's source name), matched too. */
  names: string[]
  /** The files it has now, by slot: replaced if one is uploaded. */
  has: Partial<Record<MusicSlot, string>>
}

const ACCEPT = '.wav,.aif,.aiff,.mp3,.m4a,.aac,.flac,.ogg,.mp4,.mov,audio/*'
/** Not in React's input typings: turns the picker into a folder picker. */
const FOLDER_PICKER = { webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>

type RowState = BulkRow

export function MusicBulkAdd({
  open,
  onOpenChange,
  targets,
  allowNew,
  upload,
  onDone,
  where,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  targets: BulkTarget[]
  /** Files that match nothing can be added as new music (the library). */
  allowNew?: boolean
  /** Upload one file as `slot` of a target (or of new music, `target` null). */
  upload: (target: string | null, file: File, slot: MusicSlot, onProgress: (p: number) => void) => Promise<void>
  onDone: () => void
  /** "this cut's music", "your library". */
  where: string
}) {
  const [rows, setRows] = React.useState<RowState[]>([])
  const [slot, setSlot] = React.useState<MusicSlot>('temp')
  const [over, setOver] = React.useState(false)
  const [running, setRunning] = React.useState(false)
  const input = React.useRef<HTMLInputElement>(null)
  const folder = React.useRef<HTMLInputElement>(null)

  const [anyway, setAnyway] = React.useState(false)

  const add = (picked: { file: File; dirs: string[] }[]) => {
    // A folder brings its sidecars too (macOS's ._ files, .DS_Store): music only.
    const audio = picked.filter(
      ({ file: f }) => !f.name.startsWith('.') && (/\.(wav|aiff?|mp3|m4a|aac|flac|ogg|mp4|mov)$/i.test(f.name) || f.type.startsWith('audio/')),
    )
    // The rows here keep their choices; the new files are matched to the
    // music no row has yet, and listed folder by folder, as on disk.
    setRows((cur) =>
      addBulkRows(
        cur,
        audio,
        targets.map((t) => ({ id: t.id, names: [t.label, ...t.names] })),
        !!allowNew,
      ),
    )
    setAnyway(false)
  }

  const go = async () => {
    setRunning(true)
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]
      if (r.done || r.target === SKIP) continue
      const set = (p: Partial<RowState>) => setRows((cur) => cur.map((x, j) => (j === i ? { ...x, ...p } : x)))
      set({ progress: 0, error: undefined })
      try {
        await upload(r.target === NEW ? null : r.target, r.file, slot, (p) => set({ progress: p }))
        set({ done: true, doneAs: slot, progress: 1 })
      } catch (e) {
        set({ error: e instanceof Error ? e.message : 'Failed', progress: undefined })
      }
    }
    setRunning(false)
    onDone()
  }

  const todo = rows.filter((r) => !r.done && r.target !== SKIP).length
  // More than one file for the same music: each would replace the one before.
  const conflicts = bulkConflicts(rows, slot)
  const clashing = new Set([...conflicts.values()].flat())
  const blocked = conflicts.size > 0 && !anyway
  const byId = new Map(targets.map((t) => [t.id, t]))

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        if (running) return
        if (!o) setRows([])
        onOpenChange(o)
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content
          aria-describedby={undefined}
          className={cn(
            'fixed left-1/2 top-1/2 z-50 flex max-h-[90dvh] w-[min(820px,96vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-primary shadow-2xl outline-none',
            over && 'ring-2 ring-accent',
          )}
          onDragOver={(e) => {
            e.preventDefault()
            setOver(true)
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault()
            setOver(false)
            // Folders too: every file in them, however deep.
            void collectDataTransfer(e.dataTransfer).then((c) => add(c.files))
          }}
        >
          <div className="flex items-center gap-2 border-b border-border px-4 py-3">
            <Dialog.Title className="text-sm font-medium text-text-primary">Add music files</Dialog.Title>
            <span className="text-xs text-text-tertiary">matched by name to {where}</span>
            <Dialog.Close className="ml-auto rounded p-1 text-text-secondary hover:bg-bg-hover" aria-label="Close" disabled={running}>
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-xs">
            <span className="text-text-tertiary">Add as</span>
            <div className="inline-flex rounded-md bg-bg-secondary p-0.5">
              {(['temp', 'master'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  disabled={running}
                  onClick={() => setSlot(s)}
                  className={cn('rounded px-2.5 py-1', slot === s ? 'bg-bg-hover text-text-primary' : 'text-text-secondary hover:text-text-primary')}
                >
                  {s === 'temp' ? 'Temp' : 'Master'}
                </button>
              ))}
            </div>
            <input
              ref={input}
              type="file"
              multiple
              accept={ACCEPT}
              className="hidden"
              onChange={(e) => {
                add(Array.from(e.target.files ?? []).map((file) => ({ file, dirs: [] })))
                e.target.value = ''
              }}
            />
            <input
              ref={folder}
              type="file"
              {...FOLDER_PICKER}
              className="hidden"
              onChange={(e) => {
                add(collectInputFiles(e.target.files ?? []).files)
                e.target.value = ''
              }}
            />
            <Button variant="secondary" size="sm" className="ml-auto" disabled={running} onClick={() => folder.current?.click()}>
              <FolderOpen className="mr-1.5 h-3.5 w-3.5" /> Choose folder
            </Button>
            <Button variant="secondary" size="sm" disabled={running} onClick={() => input.current?.click()}>
              <Upload className="mr-1.5 h-3.5 w-3.5" /> Choose files
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            {!rows.length ? (
              <div className="rounded-lg border border-dashed border-border p-10 text-center text-sm text-text-secondary">
                <Music className="mx-auto mb-2 h-6 w-6 text-text-tertiary" />
                Drop the composer&apos;s tracks and needle drops here, files or whole folders: the same ones you brought into Avid.
                <p className="mt-1 text-xs text-text-tertiary">Each finds its music by name; check the matches before uploading.</p>
              </div>
            ) : (
              <table className="w-full text-sm">
                <tbody>
                  {rows.map((r, i) => {
                    const t = byId.get(r.target)
                    const replaces = t?.has[slot]
                    const clash = clashing.has(i)
                    const others = clash ? (conflicts.get(r.target) ?? []).filter((j) => j !== i) : []
                    return (
                      <tr key={`${r.file.name}-${i}`} className="border-t border-border first:border-t-0">
                        <td className="max-w-0 py-1.5 pr-2">
                          {r.dirs.length > 0 && (i === 0 || rows[i - 1].dirs.join('/') !== r.dirs.join('/')) && (
                            <div className="mb-0.5 mt-1 truncate text-[11px] font-medium text-text-secondary">{r.dirs.join(' / ')}</div>
                          )}
                          <div className="truncate text-text-primary" title={[...r.dirs, r.file.name].join('/')}>{r.file.name}</div>
                          <div className="text-[11px] text-text-tertiary">{(r.file.size / 1e6).toFixed(1)} MB</div>
                        </td>
                        <td className="w-[45%] py-1.5 pr-2">
                          <select
                            value={r.target}
                            disabled={running || r.done}
                            onChange={(e) => {
                              setRows((cur) => cur.map((x, j) => (j === i ? { ...x, target: e.target.value, score: 1, manual: true } : x)))
                              setAnyway(false)
                            }}
                            className="w-full rounded border border-border bg-bg-secondary px-1.5 py-1 text-xs text-text-primary"
                          >
                            <option value={SKIP}>Skip</option>
                            {allowNew && <option value={NEW}>Add as new music</option>}
                            {targets.map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.label}
                              </option>
                            ))}
                          </select>
                          {replaces && !r.done && (
                            <div className="mt-0.5 truncate text-[11px] text-text-tertiary" title={replaces}>
                              Replaces {replaces} (kept in its history)
                            </div>
                          )}
                          {clash && (
                            <div className="mt-0.5 text-[11px] text-amber-300" title={others.map((j) => [...rows[j].dirs, rows[j].file.name].join('/')).join('\n')}>
                              Also picked for:{' '}
                              {others.map((j) => [...rows[j].dirs, rows[j].file.name].join(' / ')).join(', ')}
                            </div>
                          )}
                        </td>
                        <td className="w-24 py-1.5 text-right text-[11px]">
                          {r.error ? (
                            <span className="inline-flex items-center gap-1 text-status-error" title={r.error}>
                              <AlertTriangle className="h-3 w-3" /> Failed
                            </span>
                          ) : r.done ? (
                            <span className="inline-flex items-center gap-1 text-emerald-400">
                              <Check className="h-3 w-3" /> Done
                            </span>
                          ) : r.progress !== undefined ? (
                            <span className="inline-flex items-center gap-1 text-text-secondary">
                              <Loader2 className="h-3 w-3 animate-spin" /> {Math.round(r.progress * 100)}%
                            </span>
                          ) : r.manual ? (
                            <span className="text-text-secondary">{r.target === SKIP ? 'Skipped' : 'Picked by hand'}</span>
                          ) : r.target === SKIP ? (
                            <span className="text-text-tertiary">No match</span>
                          ) : r.target === NEW ? (
                            <span className="text-text-secondary">New</span>
                          ) : (
                            <span className={r.score >= 0.95 ? 'text-emerald-400' : 'text-amber-300'}>{r.score >= 0.95 ? 'Same name' : 'Close'}</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
          <div className="flex items-center gap-2 border-t border-border px-4 py-3">
            <span className="text-xs text-text-tertiary">
              {rows.length ? `${todo} to upload as ${slot === 'temp' ? 'temps' : 'masters'}` : ''}
            </span>
            {conflicts.size > 0 && (
              <label className="flex items-center gap-1.5 text-xs text-amber-300">
                <input type="checkbox" checked={anyway} disabled={running} onChange={(e) => setAnyway(e.target.checked)} />
                {conflicts.size === 1 ? '1 music has' : `${conflicts.size} have`} more than one file: upload anyway (each replaces the one before; all stay in its history)
              </label>
            )}
            <Button size="sm" className="ml-auto" disabled={!todo || running || blocked} onClick={() => void go()}>
              {running ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Upload className="mr-1.5 h-3.5 w-3.5" />}
              Upload {todo || ''}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
