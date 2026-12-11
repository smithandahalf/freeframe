'use client'

/**
 * "Fields N Visible" (fork, after Frame.io): which columns the list view
 * shows after Name, and in what order. Switch one off or on, or drag it by its
 * handle to move it. Kept per project, like the rest of the view.
 */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import {
  Calendar,
  CircleDot,
  Equal,
  Hash,
  HardDrive,
  ListChecks,
  MessageSquare,
  Search,
  UserSquare,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useViewStore } from '@/stores/view-store'
import { LIST_FIELDS, visibleListFields, type ListField } from '@/lib/list-fields'

const FIELD_INFO: Record<ListField, { label: string; icon: React.ElementType }> = {
  status: { label: 'Status', icon: CircleDot },
  date: { label: 'Date Uploaded', icon: Calendar },
  uploader: { label: 'Uploader', icon: UserSquare },
  comments: { label: 'Comment Count', icon: MessageSquare },
  size: { label: 'File Size', icon: HardDrive },
  version: { label: 'Version', icon: Hash },
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative h-5 w-9 shrink-0 rounded-full transition-colors',
        checked ? 'bg-accent' : 'bg-bg-hover',
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform',
          checked ? 'translate-x-[18px]' : 'translate-x-0.5',
        )}
      />
    </button>
  )
}

export function FieldsPopover() {
  const { listFieldOrder, listFieldsHidden, showUploader, showFileSize, setListFieldOrder, setListFieldShown } =
    useViewStore()
  const [query, setQuery] = React.useState('')
  const [dragging, setDragging] = React.useState<ListField | null>(null)
  const [overIndex, setOverIndex] = React.useState<number | null>(null)

  const known = (listFieldOrder ?? []).filter((f) => LIST_FIELDS.includes(f))
  const order = [...known, ...LIST_FIELDS.filter((f) => !known.includes(f))]
  const visible = new Set(visibleListFields(listFieldOrder, listFieldsHidden, showUploader, showFileSize))
  const q = query.trim().toLowerCase()
  const listed = q ? order.filter((f) => FIELD_INFO[f].label.toLowerCase().includes(q)) : order

  function drop(target: number) {
    if (!dragging) return
    const next = order.filter((f) => f !== dragging)
    const at = Math.max(0, Math.min(next.length, target > order.indexOf(dragging) ? target - 1 : target))
    next.splice(at, 0, dragging)
    setListFieldOrder(next)
    setDragging(null)
    setOverIndex(null)
  }

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[13px] text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary data-[state=open]:bg-bg-hover data-[state=open]:text-text-primary"
        >
          <ListChecks className="h-4 w-4" />
          <span>Fields</span>
          <span className="text-text-tertiary">{visible.size} Visible</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          className="z-50 w-72 rounded-xl border border-border bg-bg-elevated p-3 shadow-xl"
        >
          <p className="px-1 text-xs text-text-tertiary">Fields ({order.length})</p>
          <label className="mt-2 flex h-8 items-center gap-2 rounded-md border border-border bg-bg-secondary px-2.5">
            <Search className="h-3.5 w-3.5 text-text-tertiary" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search fields"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-text-primary outline-none placeholder:text-text-tertiary"
            />
          </label>
          <ul className="mt-2 space-y-0.5" onDragOver={(e) => e.preventDefault()}>
            {listed.map((f) => {
              const { label, icon: Icon } = FIELD_INFO[f]
              const index = order.indexOf(f)
              return (
                <li
                  key={f}
                  draggable={!q}
                  onDragStart={(e) => {
                    setDragging(f)
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', f)
                  }}
                  onDragEnd={() => {
                    setDragging(null)
                    setOverIndex(null)
                  }}
                  onDragOver={(e) => {
                    if (!dragging) return
                    e.preventDefault()
                    const r = e.currentTarget.getBoundingClientRect()
                    setOverIndex(e.clientY < r.top + r.height / 2 ? index : index + 1)
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    if (overIndex !== null) drop(overIndex)
                  }}
                  className={cn(
                    'relative flex h-9 items-center gap-2.5 rounded-md px-1.5 text-[13px] text-text-primary',
                    dragging === f && 'opacity-40',
                    !q && 'hover:bg-bg-hover',
                  )}
                >
                  {overIndex === index && dragging && dragging !== f && (
                    <span className="absolute inset-x-1 -top-px h-0.5 rounded bg-accent" />
                  )}
                  {overIndex === index + 1 && dragging && index === order.length - 1 && (
                    <span className="absolute inset-x-1 -bottom-px h-0.5 rounded bg-accent" />
                  )}
                  <Equal
                    className={cn('h-4 w-4 shrink-0 text-text-tertiary', q ? 'opacity-30' : 'cursor-grab')}
                    aria-hidden
                  />
                  <Icon className="h-4 w-4 shrink-0 text-text-tertiary" />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  <Switch checked={visible.has(f)} onChange={(v) => setListFieldShown(f, v)} label={`Show ${label}`} />
                </li>
              )
            })}
            {listed.length === 0 && <li className="px-1.5 py-2 text-xs text-text-tertiary">No field by that name.</li>}
          </ul>
          <p className="mt-2 px-1 text-[11px] text-text-tertiary">Drag ≡ to reorder. Name always comes first.</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
