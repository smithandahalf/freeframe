'use client'

import * as React from 'react'
import useSWR from 'swr'
import * as Dialog from '@radix-ui/react-dialog'
import { ChevronDown, CloudUpload, Link as LinkIcon, MinusCircle, MoreHorizontal, Plus, Trash2, X } from 'lucide-react'
import { api } from '@/lib/api'
import { cn, copyToClipboard } from '@/lib/utils'
import { withBasePath } from '@/lib/base-path'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ContextMenuArea, DotsMenu, MenuAction, MenuSeparator } from '@/components/shared/item-menu'
import type { FolderTreeNode } from '@/types'
import { NEW_UPLOAD_LINK_EVENT } from './menus/folder-menu'
import { publicOrigin } from '@/lib/public-url'

export interface UploadLink {
  id: string
  token: string
  title: string
  message: string | null
  folder_id: string | null
  folder_name: string | null
  is_enabled: boolean
  is_expired: boolean
  expires_at: string | null
  upload_count: number
  last_upload_at: string | null
  created_at: string | null
  created_by_name: string | null
}

export function uploadLinkUrl(token: string): string {
  return `${publicOrigin()}${withBasePath(`/u/${token}`)}`
}

function flatten(nodes: FolderTreeNode[], depth = 0): { id: string; label: string }[] {
  return nodes.flatMap((n) => [{ id: n.id, label: `${' '.repeat(depth)}${n.name}` }, ...flatten(n.children, depth + 1)])
}

function CreateUploadLinkDialog({
  open, onOpenChange, projectId, projectName, tree, defaultFolderId, onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  projectName: string
  tree: FolderTreeNode[]
  defaultFolderId: string | null
  onCreated: (link: UploadLink) => void
}) {
  const [title, setTitle] = React.useState('')
  const [folderId, setFolderId] = React.useState<string>('')
  const [message, setMessage] = React.useState('')
  const [expires, setExpires] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [wasOpen, setWasOpen] = React.useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setTitle('')
      setFolderId(defaultFolderId ?? '')
      setMessage('')
      setExpires('')
      setError(null)
    }
  }
  const folders = React.useMemo(() => flatten(tree), [tree])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const link = await api.post<UploadLink>(`/projects/${projectId}/upload-links`, {
        title: title.trim(),
        message: message.trim() || null,
        folder_id: folderId || null,
        // End of the chosen day, local time.
        expires_at: expires ? new Date(`${expires}T23:59:59`).toISOString() : null,
      })
      onCreated(link)
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the link')
    } finally {
      setBusy(false)
    }
  }

  const field = 'w-full rounded-md border border-border bg-bg-primary px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent'
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-bg-secondary p-5 shadow-xl">
          <Dialog.Close className="absolute right-3 top-3 text-text-tertiary hover:text-text-primary">
            <X className="h-4 w-4" />
          </Dialog.Close>
          <Dialog.Title className="text-sm font-semibold text-text-primary">New upload link</Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-text-tertiary">
            Anyone with the link can send files into the folder you pick. No account needed.
          </Dialog.Description>
          <form onSubmit={submit} className="mt-4 space-y-3">
            <label className="block space-y-1">
              <span className="text-xs text-text-secondary">Title</span>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Music stems" autoFocus maxLength={255} />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-text-secondary">Files go into</span>
              <select value={folderId} onChange={(e) => setFolderId(e.target.value)} className={field}>
                <option value="">{projectName} (top level)</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>{f.label}</option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-text-secondary">Message for the sender (optional)</span>
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={3}
                maxLength={4000}
                placeholder="Please send WAV stems, 48 kHz, one per instrument."
                className={cn(field, 'resize-none')}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-text-secondary">Stops working after (optional)</span>
              <input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} className={field} />
            </label>
            {error && <p className="text-xs text-status-error">{error}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" size="sm" disabled={!title.trim() || busy}>{busy ? 'Creating…' : 'Create link'}</Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** The project sidebar's "Upload Links": make, copy, pause and delete them. */
export function UploadLinksSection({
  projectId, projectName, tree, currentFolderId,
}: {
  projectId: string
  projectName: string
  tree: FolderTreeNode[]
  currentFolderId: string | null
}) {
  const key = `/projects/${projectId}/upload-links`
  const { data, mutate } = useSWR<UploadLink[]>(key, () => api.get<UploadLink[]>(key))
  const links = Array.isArray(data) ? data : []
  const [expanded, setExpanded] = React.useState(true)
  const [creating, setCreating] = React.useState(false)
  const [copied, setCopied] = React.useState<string | null>(null)
  // A folder's "Create Upload Link" opens New with that folder chosen.
  const [presetFolder, setPresetFolder] = React.useState<string | null>(null)
  React.useEffect(() => {
    const open = (e: Event) => {
      const folderId = (e as CustomEvent<{ folderId?: string }>).detail?.folderId ?? null
      setPresetFolder(folderId)
      setExpanded(true)
      setCreating(true)
    }
    window.addEventListener(NEW_UPLOAD_LINK_EVENT, open)
    return () => window.removeEventListener(NEW_UPLOAD_LINK_EVENT, open)
  }, [])

  const copy = async (link: UploadLink) => {
    if (await copyToClipboard(uploadLinkUrl(link.token))) {
      setCopied(link.id)
      setTimeout(() => setCopied((c) => (c === link.id ? null : c)), 1500)
    }
  }
  const toggle = async (link: UploadLink) => {
    await api.patch(`/upload-links/${link.id}`, { is_enabled: !link.is_enabled }).catch(() => {})
    mutate()
  }
  const remove = async (link: UploadLink) => {
    if (!window.confirm(`Delete the upload link "${link.title}"? Files already sent stay where they are.`)) return
    await api.delete(`/upload-links/${link.id}`).catch(() => {})
    mutate()
  }

  return (
    <div className="px-3 py-2 border-t border-border">
      <div className="w-full flex items-center justify-between px-2 mb-1">
        <button
          type="button"
          className="text-2xs font-semibold text-text-tertiary uppercase tracking-wider"
          onClick={() => setExpanded((v) => !v)}
        >
          Upload Links
        </button>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="text-text-tertiary hover:text-text-primary transition-colors"
            title="New upload link"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="text-text-tertiary hover:text-text-primary transition-colors"
            aria-label={expanded ? 'Collapse upload links' : 'Expand upload links'}
          >
            <ChevronDown className={cn('h-3 w-3 transition-transform', !expanded && '-rotate-90')} />
          </button>
        </div>
      </div>
      {expanded && (
        <div className="space-y-0.5">
          {links.length === 0 && (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="w-full px-2 py-1.5 text-left text-xs text-text-tertiary hover:text-text-secondary"
            >
              Let someone send you files without an account…
            </button>
          )}
          {links.map((link) => {
            const off = !link.is_enabled || link.is_expired
            const menu = (
              <>
                <MenuAction icon={LinkIcon} onSelect={() => { void copy(link) }} immediate>Copy Link</MenuAction>
                <MenuSeparator />
                <MenuAction icon={MinusCircle} onSelect={() => { void toggle(link) }}>
                  {link.is_enabled ? 'Turn Off' : 'Turn On'}
                </MenuAction>
                <MenuAction icon={Trash2} onSelect={() => { void remove(link) }} danger>Delete</MenuAction>
              </>
            )
            return (
              <ContextMenuArea key={link.id} items={menu}>
                <div
                  className="group w-full flex items-center gap-2 px-2 py-1.5 rounded text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary cursor-pointer"
                  onClick={() => { void copy(link) }}
                  title={`Click to copy the link · into ${link.folder_name ?? projectName}`}
                >
                  <CloudUpload className={cn('h-4 w-4 shrink-0', off && 'opacity-40')} />
                  <span className={cn('truncate flex-1', off && 'text-text-tertiary line-through')}>{link.title}</span>
                  <span className="shrink-0 text-[10px] text-text-tertiary">
                    {copied === link.id ? 'Copied' : link.upload_count > 0 ? `${link.upload_count} file${link.upload_count === 1 ? '' : 's'}` : ''}
                  </span>
                  <DotsMenu items={menu}>
                    <button
                      type="button"
                      aria-label={`${link.title} menu`}
                      className="h-5 w-5 flex items-center justify-center rounded text-text-tertiary hover:text-text-primary opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>
                  </DotsMenu>
                </div>
              </ContextMenuArea>
            )
          })}
        </div>
      )}
      <CreateUploadLinkDialog
        open={creating}
        onOpenChange={(v) => {
          setCreating(v)
          if (!v) setPresetFolder(null)
        }}
        projectId={projectId}
        projectName={projectName}
        tree={tree}
        defaultFolderId={presetFolder ?? currentFolderId}
        onCreated={(link) => {
          mutate()
          void copy(link)
        }}
      />
    </div>
  )
}
