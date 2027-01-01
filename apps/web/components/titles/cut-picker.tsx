'use client'

import * as React from 'react'
import useSWR from 'swr'
import { Film } from 'lucide-react'
import { api } from '@/lib/api'
import type { AssetResponse, AssetVersion } from '@/types'
import type { CutInfo } from '@/lib/edit-history'
import type { Still } from './title-design'

const assetsKey = (id: string) => '/projects/' + id + '/assets?recursive=true&include_failed=true'
const versionsKey = (id: string) => '/assets/' + id + '/versions'

export function CutPicker({ projectId, cuts, still, onChange }: {
  projectId: string
  cuts: CutInfo[]
  still: Still | null
  onChange: (value: Still | null) => void
}) {
  const [open, setOpen] = React.useState(false)
  const [stack, setStack] = React.useState('')
  const [query, setQuery] = React.useState('')
  const dialog = React.useRef<HTMLDialogElement>(null)
  const assets = useSWR(open || still ? assetsKey(projectId) : null, (key: string) => api.get<AssetResponse[]>(key))
  const videos = assets.data?.filter(a => a.project_id === projectId && !a.deleted_at && a.asset_type === 'video')
  const active = open ? stack : still?.asset_id
  const video = videos?.find(a => a.id === active)
  const versions = useSWR(video ? versionsKey(video.id) : null, (key: string) => api.get<AssetVersion[]>(key))
  const ready = versions.data?.filter(v => v.asset_id === active && !v.deleted_at && v.processing_status === 'ready')
    .sort((a,b) => Number(b.is_current ?? false) - Number(a.is_current ?? false) || b.version_number - a.version_number)
  const current = ready?.find(v => v.id === still?.version_id || (!still?.version_id && v.is_current))
  const matches = (id: string) => cuts.filter(c => c.asset_id === id)
  const term = query.trim().toLowerCase()
  const results = videos?.filter(a => a.name.toLowerCase().includes(term) ||
    matches(a.id).some(c => [c.version_name, c.file_name, c.sequence_name].some(s => s?.toLowerCase().includes(term))))
  const close = () => { dialog.current?.close(); setOpen(false) }
  const button = 'rounded-md border border-border px-2 py-1.5 text-text-secondary hover:bg-bg-hover'
  return <>
    <button type="button" className={button + ' inline-flex min-w-0 max-w-full items-center gap-2'} onClick={() => {
      setStack(still?.asset_id ?? '')
      setQuery('')
      setOpen(true)
      dialog.current?.showModal()
    }}>
      <Film size={14} className="shrink-0" />
      <span className="truncate">{still ? 'Change cut' : 'Choose cut'}{still && !open && video && ' · ' + video.name}{!open && current && ' · v' + current.version_number}</span>
    </button>
    {still && <button type="button" onClick={() => onChange(null)}>Over black</button>}
    <dialog ref={dialog} aria-label="Choose a cut" onCancel={close} onKeyDown={e => e.stopPropagation()}
      className="fixed m-auto w-[42rem] max-w-[94vw] rounded-xl border border-border bg-bg-secondary p-4 text-sm text-text-primary shadow-xl backdrop:bg-black/60">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-semibold">Choose a cut</h2>
        <button type="button" className={button} onClick={close}>Cancel</button>
      </div>
      <input autoFocus type="search" value={query} placeholder="Search project videos or AAFs" aria-label="Search project videos or AAFs"
        className="mb-3 w-full rounded-md border border-border bg-bg-primary px-3 py-2"
        onChange={e => { setQuery(e.target.value); setStack('') }} />
      <div className="grid grid-cols-2 divide-x divide-border rounded-lg border border-border">
        <div className="h-[min(45vh,20rem)] overflow-auto p-2">
          {assets.error ? <button type="button" onClick={() => void assets.mutate()}>Retry loading videos</button>
            : !results ? 'Loading videos…' : !results.length ? term ? 'No matching videos' : 'No videos in this project'
            : results.map(a => <button type="button" key={a.id} aria-pressed={a.id === stack} onClick={() => setStack(a.id)}
              className="flex w-full items-center gap-2 rounded-md p-2 text-left hover:bg-bg-hover aria-pressed:bg-accent/20">
              <span className="min-w-0 flex-1 break-words">{a.name}</span>
              {matches(a.id).length > 0 && <span className="text-xs text-accent">AAF</span>}
            </button>)}
        </div>
        <div className="h-[min(45vh,20rem)] overflow-auto p-2 text-text-secondary">
          {!video ? <p className="p-2">Select a video or stack to see its versions.</p>
            : versions.error ? <button type="button" onClick={() => void versions.mutate()}>Retry loading versions</button>
            : !ready ? 'Loading versions…' : !ready.length ? 'No versions ready for playback'
            : ready.map(v => {
              const cut = matches(video.id).find(c => c.version_id === v.id)
              return <button type="button" key={v.id} aria-pressed={v.id === still?.version_id}
                className="block w-full rounded-md p-2 text-left hover:bg-bg-hover aria-pressed:bg-accent/20"
                onClick={() => {
                  onChange({ asset_id: video.id, version_id: v.id, t: still?.t ?? 0 })
                  close()
                }}>
                <span className="font-medium text-text-primary">v{v.version_number}</span>
                {v.is_current && <span className="ml-2 text-xs">Current</span>}
                {cut && <span className="ml-2 text-xs text-accent">AAF</span>}
                <span className="block break-words text-xs">{cut?.version_name || v.files?.[0]?.original_filename || video.name}</span>
              </button>
            })}
        </div>
      </div>
    </dialog>
  </>
}
