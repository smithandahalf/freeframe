'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import { MarkPlayer, type MarkPlayerHandle } from './mark-player'

type Props = React.ComponentPropsWithoutRef<typeof MarkPlayer>
type Binding = { slot: HTMLDivElement; props: Props; handle: React.ForwardedRef<MarkPlayerHandle> }
type Attach = { bind: (binding: Binding) => void; release: (slot: HTMLDivElement) => void }
const Host = React.createContext<Attach | null>(null)

// The portal target never changes. Only its location in the page does.
// Each tool still supplies its actual marks, commands, labels and playbar.
export function WorkspaceHost({ children }: { children: React.ReactNode }) {
  const [binding, attach] = React.useState<Binding | null>(null)
  const [mount] = React.useState(() => typeof document === 'undefined' ? null : document.createElement('div'))
  const slot = binding?.slot
  const timer = React.useRef<number | undefined>(undefined)
  const host = React.useMemo<Attach>(() => ({
    bind(next) {
      window.clearTimeout(timer.current)
      attach(next)
    },
    release(old) {
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => {
        attach(prev => prev?.slot === old ? null : prev)
      }, 8000)
    },
  }), [])
  React.useEffect(() => () => window.clearTimeout(timer.current), [])
  React.useLayoutEffect(() => {
    if (!slot || !mount) return
    mount.dataset.workspacePicture = ''
    slot.appendChild(mount)
    return () => { mount.remove() }
  }, [slot, mount])
  React.useEffect(() => {
    const video = slot?.querySelector('video')
    if (video && video.readyState >= 1) video.dispatchEvent(new Event('timeupdate'))
  }, [slot])
  return (
    <Host.Provider value={host}>
      {children}
      {mount && binding && createPortal(
        <MarkPlayer key={JSON.stringify([binding.props.assetId, binding.props.versionId])}
          {...binding.props} ref={binding.handle} />, mount,
      )}
    </Host.Provider>
  )
}

export const WorkspacePlayer = React.forwardRef<MarkPlayerHandle, Props>(function WorkspacePlayer(props, handle) {
  const attach = React.useContext(Host)
  const slot = React.useRef<HTMLDivElement>(null)
  const shared = Boolean(attach && props.versionId && props.src === undefined)
  React.useLayoutEffect(() => {
    if (shared && slot.current) attach?.bind({ slot: slot.current, props, handle })
  }, [shared, attach, props, handle])
  React.useLayoutEffect(() => {
    const target = slot.current
    return () => {
      target?.querySelector('video')?.pause()
      if (target) attach?.release(target)
    }
  }, [shared, attach])
  // An unresolved version must not start an unversioned stream.
  if (attach && props.src === undefined && !props.versionId) return null
  return shared ? <div ref={slot} data-workspace-slot="" /> : <MarkPlayer {...props} ref={handle} />
})

export function TrackerPicture({ children, player, paused, ...props }: Omit<Props, 'marks' | 'onMarks' | 'noMarks'> & {
  children: React.ReactNode
  player: React.RefObject<MarkPlayerHandle | null>
  paused?: boolean
}) {
  React.useEffect(() => {
    if (paused) player.current?.video()?.pause()
  }, [paused, player])
  return (
    <div className="flex max-h-[48dvh] shrink-0 gap-4 max-lg:flex-col max-lg:overflow-auto print:block print:max-h-none">
      {props.versionId && (
        <div className="w-[40%] min-w-[360px] shrink-0 self-start max-lg:w-full max-lg:min-w-0 print:hidden">
          <WorkspacePlayer {...props} ref={player} noMarks marks={{ in: null, out: null }}
            onMarks={() => {}} maxHeight="max-h-[min(32dvh,320px)]" />
        </div>
      )}
      <div className="min-w-0 flex-1 overflow-auto overscroll-contain max-lg:flex-none print:overflow-visible">{children}</div>
    </div>
  )
}
