'use client'

/** Notifications for this device (fork): turn push on or off, pick what
 *  comes through, send a test, and see your other devices. */
import * as React from 'react'
import useSWR from 'swr'
import * as Popover from '@radix-ui/react-popover'
import { Bell, BellRing, Loader2, Share, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import {
  TOPIC_LABELS, currentEndpoint, isIOS, macAppVersion, pushSupported, standalone, turnOff, turnOn,
  type PushDevice, type PushTopic,
} from '@/lib/push'
import { cn } from '@/lib/utils'

export function PushSettings() {
  const [open, setOpen] = React.useState(false)
  const { data: devices, mutate } = useSWR<PushDevice[]>(open ? '/push/devices' : null, (k: string) => api.get<PushDevice[]>(k))
  const [endpoint, setEndpoint] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [note, setNote] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (!open) return
    let live = true
    void currentEndpoint().then((e) => live && setEndpoint(e))
    return () => {
      live = false
    }
  }, [open])
  const mine = devices?.find((d) => d.endpoint === endpoint) ?? null
  const others = (devices ?? []).filter((d) => d.endpoint !== endpoint)
  const mac = macAppVersion()
  const ios = isIOS()
  const needsHomeScreen = ios && !standalone()

  const on = async () => {
    setBusy(true)
    setNote(null)
    try {
      const d = await turnOn()
      setEndpoint(d.endpoint)
      await mutate()
      setNote('On. A test is on its way.')
      void api.post('/push/test', {})
    } catch (e) {
      setNote(e instanceof ApiError ? e.detail : e instanceof Error ? e.message : 'Couldn’t turn them on')
    } finally {
      setBusy(false)
    }
  }
  const off = async (d: PushDevice) => {
    if (d.endpoint === endpoint) await turnOff(d.id)
    else await api.delete(`/push/devices/${d.id}`)
    if (d.endpoint === endpoint) setEndpoint(null)
    await mutate()
  }
  const topic = async (d: PushDevice, k: PushTopic, v: boolean) => {
    void mutate((cur) => cur?.map((x) => (x.id === d.id ? { ...x, topics: { ...x.topics, [k]: v } } : x)), { revalidate: false })
    await api.patch(`/push/devices/${d.id}`, { topics: { [k]: v } })
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" title="Notifications" aria-label="Notifications" className="inline-flex items-center rounded-md p-1.5 text-text-secondary hover:bg-bg-hover hover:text-text-primary">
          <Bell className="h-4 w-4" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 max-h-[80vh] w-80 overflow-y-auto rounded-lg border border-border bg-bg-elevated p-3 text-sm shadow-xl">
          <p className="mb-2 flex items-center gap-1.5 font-semibold text-text-primary">
            <BellRing className="h-4 w-4" /> Notifications
          </p>

          {mac > 0 ? (
            <p className="text-xs leading-relaxed text-text-secondary">
              {mac >= 3
                ? 'The Review app shows Mac notifications for direct messages, @mentions and thread replies while it’s open, even in the background. For notifications when it’s quit, turn them on in Safari or Chrome too.'
                : 'Update the Review app to get Mac notifications. Meanwhile, turn them on in Safari or Chrome.'}
            </p>
          ) : needsHomeScreen ? (
            <div className="rounded-md bg-bg-tertiary p-2.5 text-xs leading-relaxed text-text-secondary">
              <p className="font-medium text-text-primary">On iPhone and iPad, add this to your Home Screen first:</p>
              <ol className="mt-1 list-decimal space-y-0.5 pl-4">
                <li>
                  Tap <Share className="inline h-3 w-3" /> Share, then <span className="text-text-primary">Add to Home Screen</span>.
                </li>
                <li>Open it from the new icon and sign in.</li>
                <li>Come back here and turn notifications on.</li>
              </ol>
            </div>
          ) : !pushSupported() ? (
            <p className="text-xs text-text-secondary">This browser can’t receive push notifications.</p>
          ) : mine ? (
            <div>
              <p className="mb-2 text-xs text-emerald-400">On for this device ({mine.device || 'this browser'}).</p>
              <div className="space-y-1">
                {TOPIC_LABELS.map((t) => (
                  <label key={t.key} className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                    <input type="checkbox" checked={!!mine.topics[t.key]} onChange={(e) => void topic(mine, t.key, e.target.checked)} />
                    {t.label}
                  </label>
                ))}
              </div>
              <div className="mt-3 flex gap-2">
                <button type="button" onClick={() => void api.post('/push/test', {}).then(() => setNote('Test sent.'))} className="rounded-md border border-border px-2 py-1 text-xs text-text-secondary hover:bg-bg-hover">
                  Send a test
                </button>
                <button type="button" onClick={() => void off(mine)} className="rounded-md px-2 py-1 text-xs text-text-tertiary hover:text-status-error">
                  Turn off here
                </button>
              </div>
            </div>
          ) : (
            <div>
              <p className="text-xs leading-relaxed text-text-secondary">
                Get direct messages, @mentions, thread replies and comments on this device, even when FreeFrame isn’t open.
              </p>
              <button type="button" disabled={busy} onClick={() => void on()} className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Turn on for this device
              </button>
            </div>
          )}

          {note && <p className="mt-2 text-xs text-text-tertiary">{note}</p>}

          {others.length > 0 && (
            <div className="mt-3 border-t border-border pt-2">
              <p className="mb-1 text-[11px] uppercase tracking-wide text-text-tertiary">Your other devices</p>
              {others.map((d) => (
                <div key={d.id} className="flex items-center gap-2 py-0.5 text-xs text-text-secondary">
                  <span className="min-w-0 flex-1 truncate">{d.device || 'A device'}</span>
                  <button type="button" aria-label="Turn off for that device" onClick={() => void off(d)} className={cn('rounded p-0.5 text-text-tertiary hover:text-status-error')}>
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
