'use client'

import * as React from 'react'
import { claimMedia, moveVideo, parkMedia } from '@/lib/workspace-transfer'

// React owns the slot. The decoder and buffered media can outlive the slot.
// Only the primary signed-in video participates, never either Compare pane.
export function WorkspaceVideo({ mediaKey, videoRef, className, style, onClick, poster, preload }: {
  mediaKey: string
  videoRef: React.RefObject<HTMLVideoElement | null>
  className: string
  style?: React.CSSProperties
  onClick?: () => void
  poster?: string
  preload?: 'metadata'
}) {
  const slot = React.useRef<HTMLSpanElement>(null)
  const initial = React.useRef(mediaKey)
  React.useLayoutEffect(() => {
    const parent = slot.current!
    const carried = claimMedia(initial.current)
    const v = carried ?? document.createElement('video')
    if (carried) v.dataset.inherited = ''
    else delete v.dataset.inherited
    v.playsInline = true
    moveVideo(parent, v)
    videoRef.current = v
    return () => {
      if (videoRef.current === v) videoRef.current = null
      if (v.parentElement === parent) parkMedia(v)
    }
  }, [videoRef])
  React.useLayoutEffect(() => {
    const v = videoRef.current
    if (!v) return
    v.dataset.workspaceKey = mediaKey
    v.className = className
    v.style.transform = style?.transform ?? ''
    v.style.transformOrigin = String(style?.transformOrigin ?? '')
    if (poster && v.dataset.inherited === undefined) {
      if (v.getAttribute('poster') !== poster) v.poster = poster
    }
    else v.removeAttribute('poster')
    if (preload) v.preload = preload
    else v.removeAttribute('preload')
  }, [videoRef, mediaKey, className, style?.transform, style?.transformOrigin, poster, preload])
  React.useLayoutEffect(() => {
    const v = videoRef.current
    if (!v || !onClick) return
    v.addEventListener('click', onClick)
    return () => v.removeEventListener('click', onClick)
  }, [videoRef, onClick])
  return <span ref={slot} className="contents" />
}
