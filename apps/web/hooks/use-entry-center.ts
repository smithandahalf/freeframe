'use client'

import * as React from 'react'
import { followingPlayhead, rememberedSeconds } from '@/lib/playhead'
import { prepareTracker } from '@/lib/tracker-entry'
import { nearestSpan } from '@/lib/tracker-navigation'

export { nearestSpan }

// Use the exact same clock as the open player, or its saved time while loading.
export function entryTime(key: string | null, video?: HTMLVideoElement | null) {
  const saved = rememberedSeconds(key)
  return video && video.readyState >= 1 && !video.seeking && (video.currentTime > 0 || saved === null)
    ? video.currentTime : saved
}

// Keep the browsing position in this tab only, and only when Follow is off.
const browsing = new Map<string,{top:number;left:number}>()

// Center once per visit. Don't keep chasing playback, change selection, or
// scroll the page. Recheck geometry briefly as data and wrapped rows settle.
export function useEntryCenter(
  ref: React.RefObject<HTMLElement | null>,
  identity: string | null | undefined,
  target: (list: HTMLElement) => Element | null | undefined,
) {
  const state = React.useRef<{ list: HTMLElement; key: string; dispose: () => void; retry: () => void } | null>(null)
  const latest = React.useRef(target)
  React.useLayoutEffect(() => {
    latest.current = target
    const list = ref.current
    if (state.current && state.current.list === list && state.current.key === identity) {
      state.current.retry()
      return
    }
    state.current?.dispose()
    state.current = null
    if (!list || !identity || typeof window === 'undefined') return
    const query = new URLSearchParams(location.search)
    const explicit = query.has('focusRow') && query.has('focusVersion')
    const area = location.pathname + '?' + query.get('view') + ':' + identity + ':' +
      (list.querySelector('[data-seg]') ? 'dialogue' : list.querySelector('[data-nav-key]')?.getAttribute('data-nav-key') ?? '')
    const save = () => {
      if (!list.clientHeight || followingPlayhead()) return
      browsing.set(area, {top:list.scrollTop,left:list.scrollLeft})
      if (browsing.size > 40) browsing.delete(browsing.keys().next().value!)
    }
    list.addEventListener('scroll',save,{passive:true})
    let done = false
    let started = false
    let wait = 0
    let finish = 0
    let resize: ResizeObserver | undefined
    let lastRow: Element | null = null
    let initialAt = 0
    const stop = () => {
      done = true
      window.clearTimeout(wait)
      window.clearTimeout(finish)
      resize?.disconnect()
    }
    const align = (initial = false) => {
      if (done || !list.isConnected || !list.clientHeight) return
      if (!followingPlayhead() && !explicit) {
        const position = browsing.get(area)
        if (position) {
          if (position.top && list.scrollHeight <= list.clientHeight && !list.childElementCount) return
          list.scrollTop = position.top
          list.scrollLeft = position.left
          prepareTracker(ref)
        }
        return stop()
      }
      const row = latest.current(list)
      if (!row || !list.contains(row)) return
      const rect = row.getBoundingClientRect()
      if (!rect.height) return
      // Allow one early correction for a late clock restore or timecode
      // response. Do not follow subsequent playback from the observer.
      if (lastRow && lastRow !== row) {
        if (performance.now() - initialAt > 360) return stop()
        lastRow = row
      }
      const box = list.getBoundingClientRect()
      const head = list.querySelector('thead')?.getBoundingClientRect().height ?? 0
      const dy = (rect.top + rect.bottom) / 2 - (box.top + list.clientTop + (list.clientHeight + head) / 2)
      if (Math.abs(dy) > 1) {
        const glide = initial && !list.classList.contains('ff-work-scroll') && rect.top >= box.top + head && rect.bottom <= box.bottom &&
          Math.abs(dy) < list.clientHeight * .7 &&
          !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        list.scrollTo({top: Math.max(0, list.scrollTop + dy), behavior: glide ? 'smooth' : 'auto'})
        if (!glide) prepareTracker(ref)
      }
      if (!lastRow) {
        lastRow = row
        initialAt = performance.now()
        finish = window.setTimeout(stop, 750)
        // Give nearby smooth scrolls a chance to finish before correcting.
        wait = window.setTimeout(() => {
          if (done) return
          align()
          if (!done && typeof ResizeObserver !== 'undefined') {
            resize = new ResizeObserver(() => align())
            resize.observe(list)
            if (list.firstElementChild) resize.observe(list.firstElementChild)
          }
        }, 260)
      }
    }
    const retry = () => {
      if (!done && !lastRow) align(!started)
      started = true
    }
    const events = ['wheel','pointerdown','touchstart','keydown'] as const
    for (const event of events) list.addEventListener(event, stop, {passive:true})
    // A collapsed or background panel can become visible without a new render.
    const visibility = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (!list.clientHeight) {
        stop()
        lastRow = null
        started = false
      } else {
        if (!started) done = false
        retry()
      }
    })
    visibility?.observe(list)
    state.current = { list, key: identity, retry, dispose: () => {
      stop()
      visibility?.disconnect()
      list.removeEventListener('scroll',save)
      for (const event of events) list.removeEventListener(event, stop)
    }}
    retry()
  })
  React.useLayoutEffect(() => () => {
    state.current?.dispose()
    state.current = null
  }, [])
}
