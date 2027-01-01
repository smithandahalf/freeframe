'use client'

/** A cue sheet's link to your music library (fork): fill its empty details
 *  from the library, or keep what it knows there for the next film. */
import { workspaceEnabled } from '@/lib/workspace-mode'
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import Link from 'next/link'
import { Library, Loader2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'

export function MusicLibraryMenu({ assetId, projectId, canEdit, onFilled }: { assetId: string; projectId?: string; canEdit: boolean; onFilled: () => void }) {
  const [busy, setBusy] = React.useState<null | 'fill' | 'save'>(null)
  const [note, setNote] = React.useState<string | null>(null)
  const run = async (what: 'fill' | 'save') => {
    setBusy(what)
    setNote(null)
    try {
      if (workspaceEnabled() && projectId) {
        const {changed} = await api.post<{changed:number}>('/workspace-music', {action:what,project:projectId})
        setNote(changed ? `Updated ${changed} tracks` : 'No new details. Check possible matches in Browse Library.')
        if (changed && what === 'fill') onFilled()
      } else if (what === 'fill') {
        const r = await api.post<{ filled: number; music: number }>(`/assets/${assetId}/cue-sheet/fill-from-library`, {})
        setNote(r.filled ? `Filled ${r.filled} detail${r.filled === 1 ? '' : 's'} on ${r.music} piece${r.music === 1 ? '' : 's'} of music` : 'Nothing to fill: no matches, or already typed')
        if (r.filled) onFilled()
      } else {
        const r = await api.post<{ added: number; updated: number }>(`/assets/${assetId}/cue-sheet/save-to-library`, {})
        setNote(r.added || r.updated ? `Added ${r.added}, filled in ${r.updated} in your library` : 'Nothing new to keep (only music with details is kept)')
      }
    } catch (err) {
      setNote(err instanceof ApiError ? err.detail : 'That didn’t work')
    } finally {
      setBusy(null)
    }
  }
  return (
    <Popover.Root onOpenChange={(o) => o && setNote(null)}>
      <Popover.Trigger asChild>
        <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-bg-tertiary px-3 text-xs font-medium text-text-primary hover:bg-bg-hover">
          <Library className="h-3.5 w-3.5" /> Music library
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-72 rounded-lg border border-border bg-bg-elevated p-1 shadow-xl">
          {canEdit && (
            <button type="button" disabled={!!busy} onClick={() => void run('fill')} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-text-primary hover:bg-bg-hover disabled:opacity-50">
              {busy === 'fill' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>
                Fill from my library
                <span className="block text-[11px] text-text-tertiary">Fill missing credits and files for matched tracks</span>
              </span>
            </button>
          )}
          <button type="button" disabled={!!busy} onClick={() => void run('save')} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-text-primary hover:bg-bg-hover disabled:opacity-50">
            {busy === 'save' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>
              Save to my library
              <span className="block text-[11px] text-text-tertiary">Keep this film&apos;s music details for the next one</span>
            </span>
          </button>
          <Link href="/workspace/music" className="block rounded-md px-2.5 py-2 text-xs text-accent hover:bg-bg-hover">
            Open my music library →
          </Link>
          {note && <p className="px-2.5 pb-2 pt-1 text-xs text-text-secondary">{note}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
