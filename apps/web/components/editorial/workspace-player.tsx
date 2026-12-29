'use client'

import * as React from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import { pictureTime } from '@/lib/shot-tail'
import { StageGrip, useStageHeight } from '@/lib/stage-height'
import { createPortal } from 'react-dom'
import { MarkPlayer, type MarkPlayerHandle } from './mark-player'

type Props = React.ComponentPropsWithoutRef<typeof MarkPlayer>
type Binding = { slot: HTMLDivElement; props: Props; handle: React.ForwardedRef<MarkPlayerHandle> }
type Attach = { bind: (binding: Binding) => void; release: (slot: HTMLDivElement) => void }
const Host = React.createContext<Attach | null>(null)

// The portal target never changes. Only its location in the page does.
// Each tool still supplies its actual marks, commands, labels and playbar.
export class WorkspaceHost extends React.Component<{children: React.ReactNode}, {binding: Binding | null}> {
  state: { binding: Binding | null } = { binding: null }
  private target?: HTMLDivElement
  private expiry?: number
  private host: Attach = {
    bind: binding => {
      window.clearTimeout(this.expiry)
      if (!this.target) {
        this.target = document.createElement('div')
        this.target.dataset.workspacePicture = ''
      }
      if (this.target.parentElement !== binding.slot) {
        const target = this.target
        const slot = binding.slot as HTMLDivElement & { moveBefore?: (node: Node, before: Node | null) => void }
        if (target.isConnected && slot.isConnected && slot.moveBefore) slot.moveBefore(target, null)
        else slot.appendChild(target)
        delete target.dataset.parked
      }
      this.setState({binding})
    },
    release: slot => {
      if (this.target?.parentElement !== slot) return
      // A parked player can outlive the tracker for several seconds. Retire
      // the shot loop now so it cannot seek during a live handoff.
      if (this.state.binding?.props.shotMode) this.setState(({binding}) =>
        binding?.slot === slot ? { binding: { ...binding, props: { ...binding.props, shotMode: undefined } } } : null)
      // Keep the shared picture connected while the next tracker fetches its rows.
      if (this.target.querySelector('video[data-live-handoff]')) {
        this.target.dataset.parked = ''
        const body = document.body as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void }
        if (body.moveBefore && this.target.isConnected) body.moveBefore(this.target, null)
        else body.appendChild(this.target)
      } else this.target.remove()
      window.clearTimeout(this.expiry)
      // Don't retain a stream indefinitely on a page with no cut.
      this.expiry = window.setTimeout(() => {
        if (this.state.binding?.slot === slot) {
          this.target?.remove()
          this.setState({binding:null})
        }
      }, 8000)
    },
  }
  componentDidUpdate(_: unknown, prev: { binding: Binding | null }) {
    const next = this.state.binding
    if (!next || next.slot === prev.binding?.slot) return
    const video = this.target?.querySelector('video')
    if (video && video.readyState >= 1) next.props.onTime?.(pictureTime(video))
  }
  componentWillUnmount() {
    window.clearTimeout(this.expiry)
    const v = this.target?.querySelector('video')
    if (v?.dataset.liveHandoff === undefined) v?.pause()
    this.target?.remove()
  }
  render() {
    const {binding} = this.state
    return (
      <Host.Provider value={this.host}>
        {this.props.children}
        {this.target && binding && createPortal(
          <MarkPlayer key={JSON.stringify([binding.props.assetId, binding.props.versionId])}
            {...binding.props} ref={binding.handle} />, this.target,
        )}
      </Host.Provider>
    )
  }
}

export const WorkspacePlayer = React.forwardRef<MarkPlayerHandle, Props>(function WorkspacePlayer(props, handle) {
  const attach = React.useContext(Host)
  const slot = React.useRef<HTMLDivElement>(null)
  const path = usePathname()
  const query = useSearchParams()
  const zoomKey = query.get('view') === 'opticals' ? 'opticals' : path.split('/').pop()
  const shared = Boolean(attach && props.versionId && props.src === undefined)
  React.useLayoutEffect(() => {
    if (shared && slot.current) attach?.bind({ slot: slot.current, props: { ...props, zoomKey }, handle })
  }, [shared, attach, props, handle, zoomKey])
  React.useLayoutEffect(() => {
    const target = slot.current
    return () => {
      const video = target?.querySelector('video')
      if (video && video.dataset.continuePlaying === undefined) video.pause()
      if (target) attach?.release(target)
    }
  }, [shared, attach])
  // An unresolved version must not start an unversioned stream.
  if (attach && props.src === undefined && !props.versionId) return null
  return shared ? <div ref={slot} data-workspace-slot="" /> : <MarkPlayer {...props} zoomKey={zoomKey} ref={handle} />
})

export function TrackerPicture({ children, player, paused, ...props }: Omit<Props, 'marks' | 'onMarks' | 'noMarks'> & {
  children?: React.ReactNode
  player: React.RefObject<MarkPlayerHandle | null>
  paused?: boolean
}) {
  React.useEffect(() => {
    if (paused) player.current?.video()?.pause()
  }, [paused, player])
  const name = usePathname().split('/').pop()
  const [height, resize] = useStageHeight('preview-' + name)
  const stage = React.useRef<HTMLDivElement>(null)
  return (
    <>
      {children}
      {props.versionId && (
        <div ref={stage} className="ff-monitor mt-2 min-w-0 print:hidden">
          <WorkspacePlayer {...props} ref={player} zoomable noMarks marks={{ in: null, out: null }}
            onMarks={() => {}} stageHeight={height} maxHeight="max-h-[31dvh]" />
          <StageGrip target={() => stage.current?.querySelector('[data-stage]')} onChange={resize} />
        </div>
      )}
    </>
  )
}

// Resize the list without remounting either the tracker or its player.
export function WorkspaceDivider({ tool }: { tool: 'sync' | 'opticals' | 'transcript' }) {
  const key = 'ff.workspace.list.' + tool
  const grip = React.useRef<HTMLDivElement>(null)
  const drag = React.useRef<{ id: number; x: number; width: number; moved: boolean } | null>(null)

  function apply(el: HTMLDivElement, width: number | null) {
    const panel = el.parentElement!
    if (width === null) panel.style.removeProperty('--list-width')
    else panel.style.setProperty('--list-width', width + 'px')
  }
  function save(el: HTMLDivElement, reset = false) {
    if (reset) apply(el, null)
    try {
      if (reset) localStorage.removeItem(key)
      else localStorage.setItem(key, String(el.nextElementSibling!.getBoundingClientRect().width))
    } catch { /* Layout still works without storage. */ }
  }
  React.useLayoutEffect(() => {
    const el = grip.current!
    const list = el.nextElementSibling!
    try {
      const width = Number(localStorage.getItem(key))
      if (Number.isFinite(width) && width > 0) apply(el, width)
    } catch { /* Use the responsive default. */ }
    const observer = new ResizeObserver(() => {
      const width = Math.round(list.getBoundingClientRect().width)
      el.setAttribute('aria-valuetext', width + ' pixels of list width')
      el.setAttribute('aria-valuenow', String(Math.round(100 * width / Math.max(1, el.parentElement!.clientWidth))))
    })
    observer.observe(list)
    observer.observe(el.parentElement!)
    return () => observer.disconnect()
  }, [key])

  return (
    <div ref={grip} role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label="List width" aria-valuenow={0}
      data-list-grip="" className="ff-list-divider" title="Drag to resize · Double-click for List Focus · Option-double-click to reset"
      onDoubleClick={e => save(e.currentTarget, true)}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return
        const el = e.currentTarget
        el.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, x: e.clientX, moved: false, width: el.nextElementSibling!.getBoundingClientRect().width }
      }}
      onPointerMove={e => {
        const d = drag.current
        if (!d || d.id !== e.pointerId || (!d.moved && Math.abs(d.x - e.clientX) < 3)) return
        d.moved = true
        apply(e.currentTarget, Math.max(0, d.width + d.x - e.clientX))
      }}
      onLostPointerCapture={e => {
        if (drag.current?.id !== e.pointerId) return
        const moved = drag.current.moved
        drag.current = null
        if (moved) save(e.currentTarget)
      }}
      onKeyDown={e => {
        if (e.currentTarget.ownerDocument.querySelector('nav[data-list-focus]')) return
        if (!['ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key)) return
        e.stopPropagation()
        e.preventDefault()
        const el = e.currentTarget
        const width = el.nextElementSibling!.getBoundingClientRect().width
        if (e.key !== 'Enter') apply(el, width + (e.key === 'ArrowLeft' ? 24 : -24))
        save(el, e.key === 'Enter')
      }}
    />
  )
}
