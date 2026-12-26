'use client'

/**
 * Picture sync for a cut (fork). The worker finds where the AAF's picture
 * cuts fall in the video (services/picture_sync) as soon as an AAF is
 * matched with a video, and keeps the answer on the cut, so every preview,
 * the VFX tab and the music previews land on the right frame. Nobody waits
 * on the page for it: this shows how it's getting on, asks for it again,
 * and lets an editor set it by hand.
 */
import * as Popover from '@radix-ui/react-popover'
import * as React from 'react'
import useSWR from 'swr'
import { Check, ChevronDown, Loader2, Minus, Plus, ScanLine } from 'lucide-react'
import { api } from '@/lib/api'

type SyncStatus = {
  state: 'idle' | 'queued' | 'checking' | 'done' | 'unsure' | 'failed'
  frames?: number
  checked?: number
  agreed?: number
  error?: string
  frame_offset?: number | null
  /** The uploaded file's own sync, and what the playing stream adds (fork). */
  file_frames?: number
  stream_frames?: number
}

export function PictureSync({
  syncUrl,
  offset,
  canEdit,
  onSave,
  onFound,
}: {
  /** /assets/{id}/picture-sync (the current cut) or /edit-history/{id}/picture-sync. */
  syncUrl: string
  /** The saved offset; null: never found. */
  offset: number | null | undefined
  canEdit: boolean
  onSave: (frames: number) => Promise<void> | void
  /** The worker found it: refresh what shows the offset. */
  onFound?: () => void
}) {
  // Set by hand (fork): when the check reads it wrong, or to commit it.
  const [adjust, setAdjust] = React.useState<number | null>(null)
  const { data, mutate } = useSWR<SyncStatus>(syncUrl, (k: string) => api.get<SyncStatus>(k), {
    revalidateOnFocus: false,
    refreshInterval: (d) => (d && (d.state === 'queued' || d.state === 'checking') ? 3000 : 0),
  })
  const status = data?.state ?? 'idle'
  const busy = status === 'queued' || status === 'checking'
  const check = React.useCallback(async () => {
    try {
      await mutate(await api.post<SyncStatus>(syncUrl, {}), { revalidate: false })
    } catch {
      /* shown as not checked */
    }
  }, [mutate, syncUrl])
  // A cut from before this ran on the worker, never checked: ask once.
  const asked = React.useRef(false)
  React.useEffect(() => {
    if (asked.current || !canEdit || !data || data.state !== 'idle' || (offset !== null && offset !== undefined)) return
    asked.current = true
    void check()
  }, [canEdit, data, offset, check])
  // When the worker finishes, the page picks up the new offset.
  const seen = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (!data || busy) return
    const key = `${data.state}:${data.frames ?? ''}`
    if (seen.current !== null && seen.current !== key && data.state === 'done') onFound?.()
    seen.current = key
  }, [data, busy, onFound])

  const [open, setOpen] = React.useState(false)
  const unknown = offset === null || offset === undefined
  let label: string
  if (status === 'queued') label = 'Picture sync: waiting for the worker…'
  else if (status === 'checking') label = 'Checking picture sync…'
  else if (status === 'unsure' && unknown) label = "Couldn't tell picture sync from the cuts"
  else if (status === 'failed' && unknown) label = "Couldn't check picture sync"
  else if (unknown) label = 'Picture sync not checked'
  else if (offset === 0) label = 'Picture in sync with the AAF'
  else label = `Picture ${Math.abs(offset)} frame${Math.abs(offset) === 1 ? '' : 's'} ${offset > 0 ? 'late' : 'early'}: corrected`
  const warning = status === 'failed' || status === 'unsure'
  const summary = busy ? 'Checking' : warning ? 'Check sync' : unknown ? 'Unchecked' : offset === 0 ? '' : (offset > 0 ? '+' : '') + offset + 'f'
  const detail = warning ? (status === 'failed' ? 'Check failed' : 'Check inconclusive') + (unknown ? '' : ' · ' + label) : label
  return (
    <Popover.Root open={open} onOpenChange={value => { setOpen(value); if (!value) setAdjust(null) }}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={'AAF picture sync · ' + detail} title={detail}
          className="ff-aaf-trigger group inline-flex h-7 shrink-0 items-center gap-0.5 rounded text-xs text-text-secondary hover:text-text-primary print:hidden">
          <span className="rounded bg-white/10 px-1 py-px text-[10px] font-semibold uppercase tracking-wide text-text-secondary group-hover:bg-white/15 group-data-[state=open]:bg-white/15">AAF</span>
          <span className="inline-flex w-3 items-center justify-center" aria-hidden>
            {busy ? <Loader2 size={12} className="animate-spin" /> :
              !warning && offset === 0 ? <Check size={12} className="text-emerald-400" /> :
              <ScanLine size={12} className={offset || warning ? 'text-amber-300' : ''} />}
          </span>
          {summary && !busy && (warning || !unknown) && <span className="font-mono text-[11px] tabular-nums">{summary}</span>}
          <ChevronDown size={10} aria-hidden className="text-text-tertiary group-hover:text-text-primary" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} collisionPadding={10} aria-label="Picture sync"
          className="z-[90] grid w-[min(22rem,92vw)] gap-3 rounded-lg border border-border bg-bg-secondary p-3 text-xs leading-relaxed text-text-secondary shadow-xl">
      <span className="font-medium text-text-primary" role="status"
        title={
          data?.checked
            ? `${data.agreed} of ${data.checked} picture cuts agreed` +
              (data.file_frames !== undefined
                ? `. The uploaded file: ${data.file_frames} frame${Math.abs(data.file_frames) === 1 ? '' : 's'}; the stream that plays adds ${data.stream_frames ?? 0}.`
                : '')
            : data?.error || 'Found by looking where the picture cuts at each cut in the AAF'
        }
      >
        {detail}
      </span>
      {!!data?.checked && <span>{data.agreed} of {data.checked} picture cuts agreed</span>}
      {data?.error && <span className="text-amber-300">{data.error}</span>}
      {canEdit && !busy && adjust === null && (
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void check()} className="h-8 rounded-md border border-border px-3 hover:bg-bg-hover">Check sync</button>
          <button type="button" onClick={() => setAdjust(offset ?? 0)} className="h-8 rounded-md border border-border px-3 hover:bg-bg-hover">
            Set by hand
          </button>
        </div>
      )}
      {canEdit && adjust !== null && (
        <span className="inline-flex flex-wrap items-center gap-1">
          <span>Picture runs</span>
          <button type="button" aria-label="One frame earlier" onClick={() => setAdjust((a) => (a ?? 0) - 1)} className="rounded border border-border p-0.5 hover:bg-bg-hover">
            <Minus className="h-3 w-3" />
          </button>
          <input
            aria-label="Picture offset in frames"
            type="number"
            value={adjust}
            onChange={(e) => setAdjust(Math.round(Number(e.target.value) || 0))}
            className="w-12 rounded border border-border bg-bg-tertiary px-1 py-0.5 text-center text-xs text-text-primary"
          />
          <button type="button" aria-label="One frame later" onClick={() => setAdjust((a) => (a ?? 0) + 1)} className="rounded border border-border p-0.5 hover:bg-bg-hover">
            <Plus className="h-3 w-3" />
          </button>
          <span>{Math.abs(adjust) === 1 ? 'frame' : 'frames'} {adjust > 0 ? 'late' : adjust < 0 ? 'early' : '(in sync)'}</span>
          <button
            type="button"
            onClick={() => {
              const v = adjust
              setAdjust(null)
              setOpen(false)
              void onSave(v)
            }}
            className="rounded bg-accent px-2 py-0.5 font-medium text-white"
          >
            Save
          </button>
          <button type="button" onClick={() => setAdjust(null)} className="hover:text-text-primary">
            Cancel
          </button>
        </span>
      )}
      {canEdit && adjust !== null && (
        <span className="basis-full text-text-tertiary">
          To find it: open any VFX shot&apos;s quick look, turn on TC and press I to go to the shot&apos;s first frame. If
          you still see the shot before, step forward with → and count: that many frames late. If you&apos;re already into
          the shot, step back with ←: that many early. The quick look&apos;s −1f / +1f saves the same number.
        </span>
      )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
