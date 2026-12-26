'use client'

/** A still of the cut at a shot (fork), from the frame-grab API, loaded when
 *  it scrolls into view. */
import * as React from 'react'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

export function VfxThumb({
  assetId,
  versionId,
  seconds,
  className,
}: {
  assetId: string
  versionId: string | undefined
  seconds: number
  className?: string
}) {
  const ref = React.useRef<HTMLDivElement>(null)
  // Without IntersectionObserver (tests, old browsers) it just loads.
  const [visible, setVisible] = React.useState(() => typeof IntersectionObserver === 'undefined')
  React.useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setVisible(true)
        io.disconnect()
      }
    }, { rootMargin: '200px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  const key = visible && versionId ? `/assets/${assetId}/versions/${versionId}/frame?t=${seconds.toFixed(1)}` : null
  const { data, mutate } = useSWR<{ url: string }>(key, (k: string) => api.get<{ url: string }>(k), { revalidateOnFocus: false })
  // A frame the server has since cleared away (fork): ask for it again, once.
  const [retried, setRetried] = React.useState(false)
  return (
    <div ref={ref} className={cn('relative overflow-hidden rounded-md bg-black/40', className)}>
      {data?.url ? (
        // Pinned to the box (fork): Safari (the Mac app) sizes a "full height"
        // image in an aspect-ratio box by the picture itself, and cropped a
        // tall sliver of it: a frame zoomed right in.
        // eslint-disable-next-line @next/next/no-img-element -- short-lived frame URL, pinned to the box
        <img
          src={data.url}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          loading="lazy"
          onError={() => {
            if (retried) return
            setRetried(true)
            void mutate()
          }}
        />
      ) : null}
    </div>
  )
}
