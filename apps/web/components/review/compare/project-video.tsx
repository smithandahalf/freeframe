'use client'

import * as React from 'react'
import useSWR from 'swr'
import { api } from '@/lib/api'
import type { AssetResponse, AssetVersion, FolderTreeNode } from '@/types'

function folders(tree: FolderTreeNode[], prefix = ''): {id:string; path:string}[] {
  return tree.flatMap(node => {
    const path = prefix + node.name
    return [{id:node.id, path}, ...folders(node.children, path + ' / ')]
  })
}

export function ProjectVideo({ asset, right, tree, onClose, choose }: {
  asset: AssetResponse
  right: AssetVersion
  tree?: FolderTreeNode[]
  onClose: () => void
  choose: (assetId:string, version:string) => void
}) {
  const dialog = React.useRef<HTMLDialogElement>(null)
  React.useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const [folder, setFolder] = React.useState(asset.folder_id ?? 'root')
  const [selected, select] = React.useState('')
  const [filter, search] = React.useState('')
  const files = useSWR<AssetResponse[]>(`/projects/${asset.project_id}/assets?folder_id=${folder}`, (k: string) => api.get<AssetResponse[]>(k))
  const versions = useSWR<AssetVersion[]>(selected ? `/assets/${selected}/versions` : null, (k: string) => api.get<AssetVersion[]>(k))
  const items = files.data?.filter(a => a.project_id === asset.project_id && !a.deleted_at &&
    a.asset_type === 'video' && a.name.toLowerCase().includes(filter.trim().toLowerCase()))
  const ready = versions.data?.filter(v => v.asset_id === selected && v.id !== right.id &&
    !v.deleted_at && v.processing_status === 'ready').sort((a,b) => b.version_number-a.version_number)
  const field = 'min-w-0 rounded-md border border-border bg-bg-primary px-3 py-2'
  return (
    <dialog ref={dialog} aria-label="Compare project videos" onCancel={onClose}
      onKeyDown={e => e.stopPropagation()}
      className="fixed m-auto w-[30rem] max-w-[92vw] rounded-xl border border-border bg-bg-secondary p-4 text-sm text-text-primary shadow-xl backdrop:bg-black/60">
      <div className="flex items-center justify-between">
        <h2 className="font-medium">Choose the left picture</h2>
        <button type="button" className="p-2 text-text-secondary" onClick={onClose}>Cancel</button>
      </div>
      <p className="mb-3 truncate text-xs text-text-secondary">Right · {asset.name} · v{right.version_number}</p>
      <div className="grid gap-2">
        <select aria-label="Folder" className={field} value={folder} onChange={e=>{setFolder(e.target.value); select(''); search('')}}>
          <option value="root">Project root</option>
          {folders(tree ?? []).map(f=><option key={f.id} value={f.id}>{f.path}</option>)}
        </select>
        <input className={field} aria-label="Filter videos" placeholder="Find a video in this folder" value={filter} onChange={e=>{search(e.target.value);select('')}} />
        <div className="max-h-[35vh] overflow-y-auto">
          {files.error ? <button onClick={()=>void files.mutate()}>Couldn’t load videos. Retry</button> :
            !items ? 'Loading…' : !items.length ? 'No videos in this folder match.' :
            items.map(a=><button type="button" key={a.id} aria-pressed={a.id===selected} onClick={()=>select(a.id)}
              className="block w-full truncate rounded-md p-2 text-left hover:bg-bg-hover aria-pressed:bg-accent-muted">{a.name}</button>)}
        </div>
        {selected && <div className="flex max-h-[20vh] flex-wrap gap-2 overflow-y-auto border-t border-border pt-3">
          {versions.error ? <button onClick={()=>void versions.mutate()}>Couldn’t load versions. Retry</button> :
            !ready ? 'Loading…' : !ready.length ? 'No other ready versions. Choose another video.' :
            ready.map(v=><button type="button" key={v.id} className="rounded-md bg-accent-muted px-3 py-2 text-accent"
              onClick={()=>choose(selected,v.id)}>Compare v{v.version_number}</button>)}
        </div>}
      </div>
    </dialog>
  )
}
