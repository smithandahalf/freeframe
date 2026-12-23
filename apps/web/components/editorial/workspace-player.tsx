'use client'

import * as React from 'react'
import { usePathname } from 'next/navigation'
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
        binding.slot.appendChild(this.target)
      }
      this.setState({binding})
    },
    release: slot => {
      if (this.target?.parentElement !== slot) return
      this.target.remove()
      window.clearTimeout(this.expiry)
      // Don't retain a stream indefinitely on a page with no cut.
      this.expiry = window.setTimeout(() => {
        if (this.state.binding?.slot === slot) this.setState({binding:null})
      }, 8000)
    },
  }
  componentDidUpdate(_: unknown, prev: { binding: Binding | null }) {
    const next = this.state.binding
    if (!next || next.slot === prev.binding?.slot) return
    const video = this.target?.querySelector('video')
    if (video && video.readyState >= 1) next.props.onTime?.(video.currentTime)
  }
  componentWillUnmount() {
    window.clearTimeout(this.expiry)
    this.target?.querySelector('video')?.pause()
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
          <WorkspacePlayer {...props} ref={player} noMarks marks={{ in: null, out: null }}
            onMarks={() => {}} stageHeight={height} maxHeight="max-h-[31dvh]" />
          <StageGrip target={() => stage.current?.querySelector('[data-stage]')} onChange={resize} />
        </div>
      )}
    </>
  )
}
