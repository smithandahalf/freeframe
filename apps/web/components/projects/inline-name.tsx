'use client'

/**
 * A file or folder name you can rename in place (fork): with the item
 * selected, click its name to type a new one; Enter or clicking away saves, Escape cancels. Clicking the
 * name doesn't open the item. Without `onRename` it's plain text.
 */
import * as React from 'react'
import { cn } from '@/lib/utils'

export function InlineName({
  name,
  display,
  onRename,
  armed = true,
  className,
}: {
  name: string
  /** What to show when not editing (defaults to the name). */
  display?: React.ReactNode
  onRename?: (name: string) => Promise<void> | void
  /** Only rename when the item is already selected (a first click selects,
   *  as in Finder). */
  armed?: boolean
  className?: string
}) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(name)
  const [busy, setBusy] = React.useState(false)
  const input = React.useRef<HTMLInputElement>(null)
  // Selected before this press? (A press can select it first.)
  const wasArmed = React.useRef(false)
  // While typing, the file or folder around the name doesn't drag: a drag
  // in the box selects text. Back to normal once the rename is done.
  React.useEffect(() => {
    if (!editing) return
    const holder = input.current?.closest('[draggable]') as HTMLElement | null
    if (!holder) return
    const was = holder.getAttribute('draggable')
    holder.setAttribute('draggable', 'false')
    const stop = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
    }
    holder.addEventListener('dragstart', stop, true)
    return () => {
      holder.removeEventListener('dragstart', stop, true)
      if (was !== null) holder.setAttribute('draggable', was)
    }
  }, [editing])
  React.useEffect(() => {
    if (!editing) return
    const el = input.current
    if (!el) return
    el.focus()
    // Select the name without its extension, as Finder does.
    const dot = name.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 && name.length - dot <= 5 ? dot : name.length)
  }, [editing, name])

  const save = async () => {
    const next = draft.trim()
    if (!next || next === name || !onRename) {
      setEditing(false)
      setDraft(name)
      return
    }
    setBusy(true)
    try {
      await onRename(next)
      setEditing(false)
    } catch {
      setDraft(name)
      setEditing(false)
    } finally {
      setBusy(false)
    }
  }

  if (editing) {
    return (
      <input
        ref={input}
        value={draft}
        disabled={busy}
        onChange={(e) => setDraft(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        draggable={false}
        onDragStart={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') {
            e.preventDefault()
            void save()
          }
          if (e.key === 'Escape') {
            e.preventDefault()
            setDraft(name)
            setEditing(false)
          }
        }}
        onBlur={() => void save()}
        aria-label="New name"
        className="min-w-0 flex-1 rounded border border-accent bg-bg-tertiary px-1 py-0 text-sm font-medium text-text-primary outline-none"
      />
    )
  }
  return (
    <p
      className={cn(className, onRename && armed && 'cursor-text rounded hover:bg-white/5')}
      title={onRename ? (armed ? 'Click to rename' : 'Click the name again to rename') : undefined}
      onPointerDownCapture={() => {
        wasArmed.current = armed
      }}
      onClick={
        onRename && armed
          ? (e) => {
              if (!wasArmed.current) return
              e.stopPropagation()
              setDraft(name)
              setEditing(true)
            }
          : undefined
      }
      onDoubleClick={onRename && armed ? (e) => e.stopPropagation() : undefined}
    >
      {display ?? name}
    </p>
  )
}
