'use client'

/** Send the moment under the playhead to one of the project's chats (fork):
 *  the message carries a link that opens the cut at that frame. */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import { MessageSquareShare } from 'lucide-react'
import { useToast } from '@/components/shared/toast'
import { api } from '@/lib/api'
import { useChatChannels } from '@/lib/chat'
import { useDisplayTime } from '@/lib/use-display-time'
import { useReviewStore } from '@/stores/review-store'

export function SendMomentButton({ assetId, projectId }: { assetId: string; projectId: string }) {
  const [open, setOpen] = React.useState(false)
  const [at, setAt] = React.useState(0)
  const [note, setNote] = React.useState('')
  const [cid, setCid] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const toast = useToast()
  const { channels } = useChatChannels(open)
  const mine = channels.filter((c) => c.kind === 'project' && c.project_id === projectId)
  const show = useDisplayTime()
  const pick = cid ?? mine[0]?.id ?? null

  const send = async () => {
    if (!pick) return
    setBusy(true)
    try {
      await api.post(`/chat/channels/${pick}/messages`, {
        body: note.trim(),
        mentions: [],
        attachments: [{ type: 'moment', asset_id: assetId, t: at, tc: show(at) }],
      })
      toast.success('Sent to chat')
      setNote('')
      setOpen(false)
    } catch {
      toast.error("Couldn't send that")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        if (o) setAt(useReviewStore.getState().playheadTime ?? 0)
        setOpen(o)
      }}
    >
      <Popover.Trigger asChild>
        {/* Icon only (fork): named by its label and tooltip. */}
        <button
          type="button"
          aria-label="Send this moment to chat"
          title="Send this moment (with its timecode) to the project's chat"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary outline-none transition-colors hover:bg-bg-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-bg-hover data-[state=open]:text-text-primary"
        >
          <MessageSquareShare className="h-4 w-4" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-72 rounded-lg border border-border bg-bg-elevated p-3 shadow-xl">
          <p className="text-xs font-medium text-text-secondary">
            Send <span className="font-mono text-text-primary">{show(at)}</span> to chat
          </p>
          {mine.length > 1 && (
            <select
              value={pick ?? ''}
              onChange={(e) => setCid(e.target.value)}
              className="mt-2 w-full rounded-md border border-border bg-bg-tertiary px-2 py-1 text-xs text-text-primary focus:outline-none"
            >
              {mine.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </select>
          )}
          <textarea
            autoFocus
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send()
              }
            }}
            rows={3}
            placeholder="Say something about it (optional)"
            className="mt-2 w-full resize-none rounded-md border border-border bg-bg-tertiary px-2 py-1.5 text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none"
          />
          <div className="mt-2 flex items-center justify-between">
            <span className="truncate text-[11px] text-text-tertiary">{pick ? `#${mine.find((c) => c.id === pick)?.name ?? ''}` : 'Loading chats…'}</span>
            <button
              type="button"
              disabled={!pick || busy}
              onClick={() => void send()}
              className="rounded-md bg-accent px-3 py-1 text-xs font-medium text-white disabled:opacity-50"
            >
              Send
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
