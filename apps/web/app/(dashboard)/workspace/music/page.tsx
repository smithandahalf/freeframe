'use client'

/** My music library (fork): music details kept once and reused in every
 *  project's cue sheet (Music library › Fill from my library). */
import { workspaceEnabled } from '@/lib/workspace-mode'
import * as React from 'react'
import { MusicBrowser } from '@/components/editorial/music-browser'
import Link from 'next/link'
import useSWR from 'swr'
import { ArrowLeft, Download, Library, Music, Plus, Search, Trash2 } from 'lucide-react'
import { MusicBulkAdd, type BulkTarget } from '@/components/editorial/music-bulk-add'
import { putFile, titleFromFile } from '@/lib/music-match'
import { api, ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'

type Entry = {
  id: string
  source_name: string
  title: string
  composer: string
  publisher: string
  pro: string
  license_status: string
  notes: string
  /** Its temp and master (fork): kept here when uploaded to a cue sheet. */
  files?: { temp?: { name: string; link?: string | null }; master?: { name: string; link?: string | null } }
}

/** A library song's temp or master: play it (opens in a new tab) or download it (fork). */
function FileChip({ entry, slot }: { entry: Entry; slot: 'temp' | 'master' }) {
  const f = entry.files?.[slot]
  if (!f) return <span className="block px-1.5 py-1 text-xs text-text-tertiary">—</span>
  const open = async (download: boolean) => {
    const q = new URLSearchParams({ slot, ...(download ? { download: 'true' } : {}) })
    const r = await api.get<{ url: string }>(`/me/music-library/${entry.id}/file?${q}`)
    window.open(r.url, '_blank', 'noopener')
  }
  return (
    <span className="flex items-center gap-1 px-1.5 py-1 text-xs">
      <button type="button" onClick={() => void open(false)} title={`Play ${f.name}`} className="min-w-0 truncate text-left text-accent hover:underline">
        {f.name || (slot === 'temp' ? 'Temp' : 'Master')}
      </button>
      <button type="button" onClick={() => void open(true)} title="Download" aria-label={`Download ${f.name}`} className="shrink-0 rounded p-0.5 text-text-tertiary hover:text-text-primary">
        <Download className="h-3 w-3" />
      </button>
    </span>
  )
}

type TextKey = Exclude<keyof Entry, 'files'>
const COLS: { key: TextKey; label: string; width: string }[] = [
  { key: 'title', label: 'Title', width: 'min-w-[14rem]' },
  { key: 'composer', label: 'Composer', width: 'min-w-[11rem]' },
  { key: 'publisher', label: 'Publisher', width: 'min-w-[11rem]' },
  { key: 'pro', label: 'PRO', width: 'min-w-[6rem]' },
  { key: 'license_status', label: 'Licence', width: 'min-w-[8rem]' },
  { key: 'notes', label: 'Notes', width: 'min-w-[14rem]' },
]

export default function MusicLibraryPage() {
  return workspaceEnabled() ? <MusicBrowser/> : <OriginalLibrary/>
}

function OriginalLibrary() {
  const { data, mutate } = useSWR<Entry[]>('/me/music-library', (k: string) => api.get<Entry[]>(k))
  const [q, setQ] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const rows = (Array.isArray(data) ? data : []).filter((r) =>
    !q.trim() ? true : `${r.title} ${r.composer} ${r.publisher} ${r.source_name}`.toLowerCase().includes(q.trim().toLowerCase()),
  )

  const save = async (r: Entry, key: TextKey, value: string) => {
    if ((r[key] ?? '') === value) return
    setError(null)
    try {
      await api.patch(`/me/music-library/${r.id}`, { [key]: value })
      void mutate((cur) => (cur ?? []).map((x) => (x.id === r.id ? { ...x, [key]: value } : x)), { revalidate: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't save that")
    }
  }

  // Many files at once (fork): each to its music by name, or new music.
  const [bulkOpen, setBulkOpen] = React.useState(false)
  const bulkTargets: BulkTarget[] = (Array.isArray(data) ? data : [])
    .map((r) => ({ id: r.id, label: r.title || r.source_name, names: [r.source_name], has: { temp: r.files?.temp?.name, master: r.files?.master?.name } }))
    .sort((a, b) => a.label.localeCompare(b.label))
  const uploadMusic = async (id: string | null, f: File, slot: 'temp' | 'master', onProgress: (p: number) => void) => {
    let entry = id
    if (!entry) {
      const made = await api.post<Entry>('/me/music-library', { source_name: f.name, title: titleFromFile(f.name) })
      entry = made.id
    }
    const start = await api.post<{ upload_url: string; key: string }>('/me/music-library/files/upload', {
      file_name: f.name,
      content_type: f.type || 'application/octet-stream',
      file_size: f.size,
    })
    await putFile(start.upload_url, f, onProgress)
    await api.put(`/me/music-library/${entry}/file`, { slot, key: start.key, name: f.name, size: f.size, type: f.type })
  }
  const add = async () => {
    const title = window.prompt('Title of the music')
    if (!title?.trim()) return
    setError(null)
    try {
      await api.post('/me/music-library', { title: title.trim() })
      void mutate()
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Couldn't add that")
    }
  }

  return (
    <div className="absolute inset-0 overflow-y-auto bg-bg-primary">
      <div className="mx-auto max-w-[1400px] px-3 py-4 sm:px-6 sm:py-5">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Link href="/workspace" className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary">
            <ArrowLeft className="h-4 w-4" /> My workspace
          </Link>
          <div className="flex-1" />
          <Button variant="secondary" size="sm" onClick={() => setBulkOpen(true)} title="Drop many tracks: each finds its music by name, or is added as new music">
            <Music className="mr-1.5 h-3.5 w-3.5" /> Add music files
          </Button>
          <Button size="sm" onClick={() => void add()}>
            <Plus className="mr-1.5 h-3.5 w-3.5" /> Add music
          </Button>
          <MusicBulkAdd
            open={bulkOpen}
            onOpenChange={setBulkOpen}
            targets={bulkTargets}
            allowNew
            upload={uploadMusic}
            onDone={() => void mutate()}
            where="your library"
          />
        </div>
        <h1 className="flex items-center gap-2 text-lg font-semibold text-text-primary">
          <Library className="h-5 w-5 text-violet-300" /> My music library
        </h1>
        <p className="mt-0.5 max-w-3xl text-sm text-text-tertiary">
          Music details and files you keep once and reuse. A temp or master uploaded to a cue sheet is kept here with its music. Add music files takes a whole folder of tracks at once. In a
          project&apos;s cue sheet, <span className="text-text-secondary">Music library › Fill from my library</span> fills empty details and files by name or
          title, and <span className="text-text-secondary">Save to my library</span> keeps a film&apos;s details and files here.
        </p>
        <div className="relative mt-4 max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find music" className="h-9 w-full rounded-md border border-border bg-bg-tertiary pl-8 pr-2 text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none" />
        </div>
        {error && <p className="mt-3 text-sm text-status-error">{error}</p>}
        {data && data.length === 0 && (
          <div className="mt-6 rounded-xl border border-dashed border-border p-8 text-center text-sm text-text-tertiary">
            Nothing here yet. Add music, or open a cue sheet and use Music library › Save to my library.
          </div>
        )}
        {rows.length > 0 && (
          <div className="mt-4 overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead className="bg-bg-secondary text-left text-[11px] uppercase tracking-wide text-text-tertiary">
                <tr>
                  {COLS.map((c) => (
                    <th key={c.key} className={`px-2 py-2 ${c.width}`}>{c.label}</th>
                  ))}
                  <th className="min-w-[9rem] px-2 py-2">Temp</th>
                  <th className="min-w-[9rem] px-2 py-2">Master</th>
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t border-border align-top hover:bg-white/[0.03]">
                    {COLS.map((c) => (
                      <td key={c.key} className="px-1 py-1">
                        <input
                          defaultValue={r[c.key]}
                          aria-label={`${c.label} of ${r.title}`}
                          onBlur={(e) => void save(r, c.key, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') e.currentTarget.blur()
                          }}
                          className="w-full rounded bg-transparent px-1.5 py-1 text-text-primary hover:bg-bg-tertiary focus:bg-bg-tertiary focus:outline-none"
                        />
                        {c.key === 'title' && r.source_name !== r.title && (
                          <span className="block truncate px-1.5 text-[10px] text-text-tertiary" title="The name in the AAF">{r.source_name}</span>
                        )}
                      </td>
                    ))}
                    <td className="max-w-[12rem] px-1 py-1"><FileChip entry={r} slot="temp" /></td>
                    <td className="max-w-[12rem] px-1 py-1"><FileChip entry={r} slot="master" /></td>
                    <td className="px-1 py-1">
                      <button
                        type="button"
                        aria-label={`Remove ${r.title}`}
                        onClick={async () => {
                          if (!window.confirm(`Remove “${r.title}” from your library?`)) return
                          await api.delete(`/me/music-library/${r.id}`)
                          void mutate()
                        }}
                        className="rounded p-1.5 text-text-tertiary hover:bg-white/10 hover:text-status-error"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
