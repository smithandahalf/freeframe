'use client'

/**
 * Comps delivered for VFX shots (fork): the Deliveries panel (upload what
 * the vendor sent, see each version's checks, set its status, match an
 * unmatched one), the newest version's chip in the tracker, and the review.
 */
import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { AlertTriangle, CheckCircle2, Film, FolderOpen, Loader2, Upload, X } from 'lucide-react'
import { collectDataTransfer, collectInputFiles } from '@/lib/upload-folder-walk'
import { cn } from '@/lib/utils'
import { useToast } from '@/components/shared/toast'
import { DeliveryReview, type ReviewCut } from '@/components/editorial/delivery-review'
import {
  DELIVERY_STATUSES,
  byFolder,
  byShot,
  shownOrder,
  deliveryStatus,
  editDelivery,
  isProcessing,
  previousOf,
  splitDeliveryFiles,
  uploadDeliveries,
  versionLabel,
  type Delivery,
  type DeliveryItem,
  type DeliveryList,
  type DeliveryStatus,
} from '@/lib/vfx-deliveries'

const ACCEPT = '.mov,.mp4,.m4v,.avi,.mkv,.webm,.mpg,.mpeg,.wmv,video/*'
/** Not in React's input typings: turns the picker into a folder picker. */
const FOLDER_PICKER = { webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>

/** The newest version of a shot, as a chip in the tracker's status cell. */
export function LatestDelivery({ versions, onOpen }: { versions: Delivery[] | undefined; onOpen: (d: Delivery) => void }) {
  const d = versions?.[0]
  if (!d) return null
  const st = deliveryStatus(d.status)
  const warn = d.checks.some((c) => c.ok === false)
  return (
    <button
      type="button"
      onClick={() => onOpen(d)}
      className="mt-1 flex items-center gap-1.5 rounded-md bg-white/5 py-0.5 pl-0.5 pr-2 text-[11px] hover:bg-white/10"
      title={`${d.name}${versions!.length > 1 ? ` (${versions!.length} versions)` : ''}`}
    >
      {d.thumbnail_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={d.thumbnail_url} alt="" className="h-5 w-9 rounded-sm object-cover" />
      ) : (
        <span className="grid h-5 w-9 place-items-center rounded-sm bg-black/40">
          {isProcessing(d) ? <Loader2 className="h-3 w-3 animate-spin text-text-tertiary" /> : <Film className="h-3 w-3 text-text-tertiary" />}
        </span>
      )}
      <span className="font-mono text-text-primary">{versionLabel(d.version)}</span>
      <span className={cn('rounded-full px-1.5', st.className)}>{st.label}</span>
      {warn && <AlertTriangle className="h-3 w-3 text-amber-400" />}
    </button>
  )
}

export function VfxDeliveries({
  projectId,
  projectName,
  list,
  mutate,
  open,
  onOpenChange,
  reviewing,
  onReview,
  cut,
  canEdit,
  onShotStatus,
}: {
  projectId: string
  projectName?: string
  list: DeliveryList | undefined
  mutate: () => void
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The delivery under review, by id. */
  reviewing: string | null
  onReview: (id: string | null) => void
  cut: ReviewCut | null
  canEdit: boolean
  /** A version approved or made final: the tracker's status changed too. */
  onShotStatus: () => void
}) {
  const toast = useToast()
  const all = React.useMemo(() => list?.deliveries ?? [], [list])
  const unmatched = all.filter((d) => !d.shot_id)
  const shots = byShot(all)
  const order = [...shots.keys()].sort()
  // Or as they're sorted in folders (a vendor's deliveries, by date…).
  const [by, setBy] = React.useState<'shot' | 'folder'>('shot')
  const folders = new Map(byFolder(all))
  const folderOrder = [...folders.keys()]
  const [over, setOver] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const input = React.useRef<HTMLInputElement>(null)
  const folder = React.useRef<HTMLInputElement>(null)

  const add = async (picked: DeliveryItem[], fromFolder = false) => {
    // From a folder: its videos only, not its sidecars (._ files), stills or notes.
    const files = fromFolder
      ? picked.filter(({ file: f }) => !f.name.startsWith('.') && splitDeliveryFiles([f]).ok.length > 0)
      : picked.filter(({ file: f }) => !f.name.startsWith('.'))
    if (!files.length) {
      if (fromFolder) toast.error('No video files in that folder (image sequences like DPX or EXR aren’t taken).')
      return
    }
    setBusy(true)
    try {
      const { started, skipped } = await uploadDeliveries(projectId, projectName, files)
      if (started) toast.success(`Uploading ${started} ${started === 1 ? 'comp' : 'comps'}: each shows here once it's in.`)
      if (skipped.length)
        toast.error(`Left out ${skipped.length}: only video files (ProRes, H.264, …), not image sequences or MXF. ${skipped.slice(0, 3).join(', ')}`)
      // A first look straight away; the list keeps refreshing while they process.
      setTimeout(() => mutate(), 2500)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not start the upload')
    } finally {
      setBusy(false)
    }
  }

  const change = async (
    d: Delivery,
    patch: Partial<Pick<Delivery, 'shot_id' | 'version' | 'status' | 'note'>> & { head_frames?: number | null },
  ) => {
    try {
      await editDelivery(projectId, d.id, patch)
      mutate()
      if (patch.status === 'approved' || patch.status === 'final') onShotStatus()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save')
    }
  }

  // The review walks through the list in the panel's order.
  const flat = shownOrder(all, by)
  const at = reviewing ? flat.findIndex((d) => d.id === reviewing) : -1
  const current = at >= 0 ? flat[at] : null

  return (
    <>
      <Dialog.Root open={open} onOpenChange={onOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
          <Dialog.Content
            aria-describedby={undefined}
            className={cn(
              'fixed inset-y-0 right-0 z-40 flex w-[min(720px,100vw)] flex-col border-l border-border bg-bg-primary shadow-2xl outline-none',
              over && 'ring-2 ring-inset ring-accent',
            )}
            onDragOver={(e) => {
              if (!canEdit) return
              e.preventDefault()
              setOver(true)
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              if (!canEdit) return
              e.preventDefault()
              setOver(false)
              // Folders too (a vendor's delivery comes as one): every video in them.
              void collectDataTransfer(e.dataTransfer).then((c) => add(c.files, true))
            }}
          >
            <div className="flex items-center gap-2 border-b border-border px-4 py-3">
              <Dialog.Title className="text-sm font-medium text-text-primary">VFX deliveries</Dialog.Title>
              <span className="text-xs text-text-tertiary">{all.length} {all.length === 1 ? 'version' : 'versions'}</span>
              <div className="ml-auto flex items-center gap-2">
                {canEdit && (
                  <>
                    <input
                      ref={input}
                      type="file"
                      multiple
                      accept={ACCEPT}
                      className="hidden"
                      onChange={(e) => {
                        void add(Array.from(e.target.files ?? []).map((file) => ({ file, dirs: [] })))
                        e.target.value = ''
                      }}
                    />
                    <input
                      ref={folder}
                      type="file"
                      {...FOLDER_PICKER}
                      className="hidden"
                      onChange={(e) => {
                        void add(collectInputFiles(e.target.files ?? []).files, true)
                        e.target.value = ''
                      }}
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => folder.current?.click()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-text-primary hover:bg-bg-hover disabled:opacity-50"
                    >
                      <FolderOpen className="h-3.5 w-3.5" /> Add folder
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => input.current?.click()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-sm text-white hover:opacity-90 disabled:opacity-50"
                    >
                      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} Add comps
                    </button>
                  </>
                )}
                <Dialog.Close className="rounded p-1 text-text-secondary hover:bg-bg-hover" aria-label="Close">
                  <X className="h-4 w-4" />
                </Dialog.Close>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {!all.length && (
                <div className="mt-10 text-center text-sm text-text-secondary">
                  <Upload className="mx-auto mb-2 h-6 w-6 text-text-tertiary" />
                  Drop the comps the vendor sent here (files or whole folders), or use Add comps or Add folder.
                  <p className="mt-1 text-xs text-text-tertiary">
                    Any video (ProRes, H.264, …). Each is matched to its shot and version by its name, like DDD_023_010_comp_v003.mov.
                  </p>
                </div>
              )}
              {all.length > 0 && folderOrder.some((f) => f) && (
                <div className="mb-3 inline-flex rounded-md bg-bg-secondary p-0.5 text-xs">
                  {(['shot', 'folder'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setBy(k)}
                      className={cn('rounded px-2.5 py-1', by === k ? 'bg-bg-hover text-text-primary' : 'text-text-secondary hover:text-text-primary')}
                    >
                      {k === 'shot' ? 'By shot' : 'By folder'}
                    </button>
                  ))}
                </div>
              )}
              {by === 'folder' && folderOrder.some((f) => f) ? (
                folderOrder.map((f) => (
                  <section key={f || '~'} className="mb-3">
                    <h3 className="mb-1 px-1 text-xs text-text-secondary">{f ? f.split('/').join(' / ') : 'VFX deliveries'}</h3>
                    {(folders.get(f) ?? []).map((d) => (
                      <Row key={d.id} d={d} shots={list?.shots ?? []} canEdit={canEdit} onReview={() => onReview(d.id)} onChange={(p) => void change(d, p)} />
                    ))}
                  </section>
                ))
              ) : (
                <>
              {unmatched.length > 0 && (
                <section className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2">
                  <h3 className="mb-1 px-1 text-xs font-medium text-amber-300">Unmatched: pick the shot</h3>
                  {unmatched.map((d) => (
                    <Row key={d.id} d={d} shots={list?.shots ?? []} canEdit={canEdit} onReview={() => onReview(d.id)} onChange={(p) => void change(d, p)} />
                  ))}
                </section>
              )}
              {order.map((shot) => (
                <section key={shot} className="mb-3">
                  <h3 className="mb-1 flex items-center gap-2 px-1 font-mono text-xs text-text-secondary">
                    {shot}
                    {!shots.get(shot)?.[0]?.in_cut && <span className="font-sans text-text-tertiary">not in the current cut</span>}
                  </h3>
                  {(shots.get(shot) ?? []).map((d) => (
                    <Row key={d.id} d={d} shots={list?.shots ?? []} canEdit={canEdit} onReview={() => onReview(d.id)} onChange={(p) => void change(d, p)} />
                  ))}
                </section>
              ))}
                </>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {current && (
        <DeliveryReview
          key={current.id}
          projectId={projectId}
          delivery={current}
          previous={previousOf(current, all)}
          cut={current.in_cut ? cut : null}
          canEdit={canEdit}
          onStatus={(s: DeliveryStatus) => void change(current, { status: s })}
          onAlign={(head) => void change(current, { head_frames: head })}
          onPrev={at > 0 ? () => onReview(flat[at - 1].id) : undefined}
          onNext={at < flat.length - 1 ? () => onReview(flat[at + 1].id) : undefined}
          onClose={() => onReview(null)}
        />
      )}
    </>
  )
}

function Row({
  d,
  shots,
  canEdit,
  onReview,
  onChange,
}: {
  d: Delivery
  shots: string[]
  canEdit: boolean
  onReview: () => void
  onChange: (p: Partial<Pick<Delivery, 'shot_id' | 'version' | 'status' | 'note'>>) => void
}) {
  const st = deliveryStatus(d.status)
  const problems = d.checks.filter((c) => c.ok === false)
  const processing = isProcessing(d)
  return (
    <div className="flex items-start gap-3 rounded-md px-1 py-1.5 hover:bg-bg-hover">
      <button type="button" onClick={onReview} disabled={processing} className="shrink-0" title="Review">
        {d.thumbnail_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={d.thumbnail_url} alt="" className="h-12 w-[86px] rounded object-cover" />
        ) : (
          <span className="grid h-12 w-[86px] place-items-center rounded bg-bg-secondary">
            {processing ? <Loader2 className="h-4 w-4 animate-spin text-text-tertiary" /> : <Film className="h-4 w-4 text-text-tertiary" />}
          </span>
        )}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm text-text-primary">{versionLabel(d.version)}</span>
          <span className="truncate text-xs text-text-tertiary" title={d.folder ? `${d.folder}/${d.name}` : d.name}>
            {d.name}
          </span>
        </div>
        {processing ? (
          <p className="text-xs text-text-tertiary">Being made playable…</p>
        ) : problems.length ? (
          <ul className="text-xs text-amber-300">
            {problems.map((c, i) => (
              <li key={i} className="flex gap-1">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {c.text}
              </li>
            ))}
          </ul>
        ) : d.checks.length ? (
          <p className="flex items-center gap-1 text-xs text-emerald-400">
            <CheckCircle2 className="h-3 w-3" /> {d.checks.filter((c) => c.ok).map((c) => c.text.split(':')[0]).join(' · ')}
          </p>
        ) : null}
        {d.tracker_held !== null && d.tracker_held !== undefined && (d.status === 'approved' || d.status === 'final') && (
          <p className="text-[11px] text-text-tertiary">
            The tracker stays “{d.tracker_held || 'no status'}”: set by hand, so deliveries leave it.
          </p>
        )}
        {canEdit && (!d.shot_id || !d.in_cut) && (
          <div className="mt-1 flex items-center gap-2 text-xs">
            <select
              value={d.shot_id}
              onChange={(e) => onChange({ shot_id: e.target.value })}
              className="rounded border border-border bg-bg-secondary px-1.5 py-0.5 text-text-primary"
            >
              <option value="">Shot…</option>
              {d.shot_id && !shots.includes(d.shot_id) && <option value={d.shot_id}>{d.shot_id}</option>}
              {shots.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1 text-text-tertiary">
              v
              <input
                type="number"
                min={0}
                defaultValue={d.version ?? ''}
                onBlur={(e) => {
                  const n = e.target.value === '' ? null : Number(e.target.value)
                  if (n !== null && n !== d.version && Number.isFinite(n)) onChange({ version: n })
                }}
                className="w-14 rounded border border-border bg-bg-secondary px-1 py-0.5 text-text-primary"
              />
            </label>
          </div>
        )}
      </div>
      {canEdit ? (
        <select
          value={d.status}
          onChange={(e) => onChange({ status: e.target.value as DeliveryStatus })}
          className={cn('shrink-0 rounded-full border-0 px-2.5 py-1 text-xs outline-none', st.className)}
        >
          {DELIVERY_STATUSES.map((o) => (
            <option key={o.value} value={o.value} className="bg-bg-secondary text-text-primary">
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-xs', st.className)}>{st.label}</span>
      )}
    </div>
  )
}
