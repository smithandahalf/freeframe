'use client'

/** A still of the cut at a shot (fork), from the frame-grab API, loaded when
 *  it scrolls into view. */
import * as React from 'react'
import useSWR from 'swr'
import { requestThumbnail } from '@/lib/shot-thumbnails'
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
      if (entries.length) setVisible(entries[entries.length - 1].isIntersecting)
    })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  const key = visible && versionId ? `/assets/${assetId}/versions/${versionId}/frame?t=${seconds.toFixed(1)}` : null
  const { data, mutate } = useSWR<{ url: string }>(key, null, { keepPreviousData: false })
  const retried = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (!key || data?.url) return
    let timer: ReturnType<typeof setTimeout>
    let cancel: (() => void) | undefined
    const load = (first: boolean) => {
      cancel = requestThumbnail(key, url => {
        if (url) void mutate({ url }, { revalidate: false })
        else if (first) timer = setTimeout(() => load(false), 1500)
      })
    }
    // Do not extract rows that only flash by during scrolling.
    timer = setTimeout(() => load(true), 60)
    return () => { clearTimeout(timer); cancel?.() }
  }, [key, data?.url, mutate])
  return (
    <div ref={ref} className={cn('relative overflow-hidden rounded-md bg-black/40', className)}>
      {data?.url ? (
        // Pinned to the box (fork): Safari (the Mac app) sizes a "full height"
        // image in an aspect-ratio box by the picture itself, and cropped a
        // tall sliver of it: a frame zoomed right in.
        // eslint-disable-next-line @next/next/no-img-element -- short-lived frame URL, pinned to the box
        <img
          key={data.url}
          src={data.url}
          onLoad={e => e.currentTarget.classList.add('ff-thumb-ready')}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          loading="lazy"
          fetchPriority="low"
          onError={() => {
            if (!key || retried.current === key) return
            retried.current = key
            void mutate(undefined, { revalidate: false })
          }}
        />
      ) : null}
    </div>
  )
}
