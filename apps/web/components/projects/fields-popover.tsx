'use client'

/**
 * "Fields N Visible" (fork, after Frame.io): which columns the list view
 * shows after Name, and in what order. Switch one off or on, or drag it by its
 * handle to move it. Kept per project, like the rest of the view.
 */
import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import * as RadixSwitch from '@radix-ui/react-switch'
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

export const FIELD_INFO: Record<ListField, { label: string; icon: React.ElementType }> = {
  status: { label: 'Status', icon: CircleDot },
  date: { label: 'Date Uploaded', icon: Calendar },
  uploader: { label: 'Uploader', icon: UserSquare },
  comments: { label: 'Comment Count', icon: MessageSquare },
  size: { label: 'File Size', icon: HardDrive },
  version: { label: 'Version', icon: Hash },
}

/** The same switch as the Appearance menu's (components/ui/setting-controls). */
function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <RadixSwitch.Root
      checked={checked}
      onCheckedChange={onChange}
      aria-label={label}
      onPointerDown={(e) => e.stopPropagation()}
      className={cn(
        'relative h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent',
        checked ? 'bg-accent' : 'bg-white/15',
      )}
    >
      <RadixSwitch.Thumb
        className={cn(
          'block h-4 w-4 rounded-full bg-white transition-transform',
          checked ? 'translate-x-[18px]' : 'translate-x-[2px]',
        )}
      />
    </RadixSwitch.Root>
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
          aria-label="Fields"
          title="Fields"
          className="flex shrink-0 items-center gap-1.5 px-2.5 py-1.5 rounded-md text-sm text-text-secondary hover:text-text-primary hover:bg-white/5 transition-colors data-[state=open]:bg-white/5 data-[state=open]:text-text-primary"
        >
          <ListChecks className="h-4 w-4" />
          <span className="hidden sm:inline">Fields</span>
          <span className="hidden sm:inline text-text-primary font-medium">{visible.size} Visible</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="z-50 w-72 rounded-xl border border-white/10 bg-[#1a1a1f] shadow-2xl p-4
            data-[state=open]:animate-in data-[state=closed]:animate-out
            data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0
            data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
        >
          <p className="text-[11px] font-medium uppercase tracking-wider text-text-tertiary">Fields</p>
          <label className="mt-3 flex h-8 items-center gap-2 rounded-md border border-white/10 bg-white/5 px-2.5">
            <Search className="h-3.5 w-3.5 text-text-tertiary" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search fields"
              className="min-w-0 flex-1 bg-transparent text-[13px] text-text-primary outline-none placeholder:text-text-tertiary"
            />
          </label>
          <ul className="-mx-1.5 mt-3 space-y-0.5" onDragOver={(e) => e.preventDefault()}>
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
                    'relative flex h-9 items-center gap-2.5 rounded-md px-1.5 text-sm text-text-secondary',
                    dragging === f && 'opacity-40',
                    !q && 'hover:bg-white/5',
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
          <p className="mt-3 text-xs text-text-tertiary">Drag ≡ to reorder. Name always comes first.</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
