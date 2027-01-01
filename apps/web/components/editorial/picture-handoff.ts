'use client'

import { clearSectionStop } from '@/lib/play-section'
import { offerMedia, finishTransfer, transferredUrl } from '@/lib/workspace-transfer'

export const playAcrossKey = 'ff.workspace.playAcross'
const shared = new Set(['vfx','cue-sheet','adr','continuity','transcript','opticals','sync'])
let stop: (() => void) | undefined

function visibleVideo(selector: string) {
  return Array.from(document.querySelectorAll<HTMLVideoElement>(selector))
    .filter(v => !v.closest('[data-parked]') && v.getBoundingClientRect().width > 0)
    .sort((a,b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]
}
function place(el: HTMLElement, rect: DOMRect, live: boolean) {
  if (live) {
    for (const [k, n] of Object.entries({ x: rect.left, y: rect.top, w: rect.width, h: rect.height })) {
      const key = '--ff-' + k
      const value = n + 'px'
      if (el.style.getPropertyValue(key) !== value) el.style.setProperty(key, value)
    }
  } else {
    Object.assign(el.style, {left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'})
  }
}

export function carryPicture(tab: string, assetId: string) {
  const clickedAt = performance.now()
  const source = visibleVideo('[data-picture-version] video[data-workspace-key]') ?? visibleVideo('[data-picture-version] video')
  const box = source?.getBoundingClientRect()
  stop?.()
  if (!source || !box?.width || !box.height) return
  if (tab === 'conform') {
    source.pause()
    document.querySelector<HTMLVideoElement>('[data-twin="previous"] video')?.pause()
    return
  }
  const version = source.closest<HTMLElement>('[data-picture-version]')?.dataset.pictureVersion
  if (!version) return
  const origin = source.closest('[data-workspace-slot]')
  clearSectionStop()
  const sameHost = shared.has(tab) && !!origin
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches
  let enabled = false
  try { enabled = localStorage.getItem(playAcrossKey) !== 'off' } catch { /* independent players */ }
  const transferring = !sameHost && (shared.has(tab) || tab === 'review' || tab === 'changes')
    && offerMedia(source)
  const live = sameHost || transferring
  const keepPlaying = live && enabled
  if (!keepPlaying) source.pause()
  if (source.closest('[data-twin="current"]')) {
    document.querySelector<HTMLVideoElement>('[data-twin="previous"] video')?.pause()
  }
  const still = live ? null : document.createElement('canvas')
  const layer = still ?? source
  const mask = document.createElement('div')
  const surface = {position:'fixed', background:'black', borderRadius:'8px', pointerEvents:'none'}
  Object.assign(mask.style, surface, {zIndex:'34'})
  mask.setAttribute('aria-hidden','true')
  place(layer, box, live)
  if (still) {
    Object.assign(still.style, surface, {objectFit:'contain', zIndex:'35'})
    still.setAttribute('aria-hidden','true')
  } else {
    source.dataset.liveHandoff = ''
    if (keepPlaying && !source.paused) source.dataset.continuePlaying = ''
  }
  layer.dataset.pictureHandoff = ''
  let captured = live
  const capture = () => {
    if (!still || captured || !source.videoWidth || source.readyState < 2) return
    const ctx = still.getContext('2d')
    if (!ctx) return
    still.width = Math.min(2560, source.videoWidth)
    still.height = Math.round(still.width * source.videoHeight / source.videoWidth)
    try { ctx.drawImage(source, 0, 0, still.width, still.height) } catch { return }
    captured = true
  }
  capture()
  let raf = 0
  let entered = false
  let oldFrames = 0
  let duration = 0
  let current = box
  let previousEase = 0
  let previousTick = 0
  let elapsed = 0
  let enteredSlot = false
  let started = -1
  let ready = 0
  let movedAt = -1
  let firstLayout = -1
  let destination: HTMLVideoElement | undefined
  let last: DOMRect | undefined
  let stable = 0
  const close = () => {
    if (stop !== close) return
    stop = undefined
    cancelAnimationFrame(raf)
    window.clearTimeout(timer)
    mask.remove()
    still?.remove()
    delete layer.dataset.pictureHandoff
    if (live) {
      if (transferring) finishTransfer(source)
      if (source.closest('[data-parked]')) source.pause()
      delete source.dataset.liveHandoff
      delete source.dataset.continuePlaying
      for (const k of ['x','y','w','h']) source.style.removeProperty('--ff-' + k)
    }
  }
  stop = close
  const timer = window.setTimeout(close, 7500)
  const target = tab === 'review' ? '[data-review-media] video' :
    tab === 'changes' ? '[data-twin="current"] video' : '[data-workspace-slot] [data-workspace-picture] video'
  const tick = (now: number) => {
    raf = requestAnimationFrame(tick)
    if (!location.pathname.split('/').includes(assetId)) return close()
    if (!captured) capture()
    if (still && captured && !still.isConnected && (!source.isConnected || !source.getClientRects().length)) {
      document.body.appendChild(still)
    }
    const active = document.querySelector('[data-tab][aria-current="page"]')?.getAttribute('data-tab')
    if (active !== (tab === 'opticals' ? 'sync' : tab)) {
      if (entered) close()
      return
    }
    entered = true
    if (document.querySelector('[data-no-picture]')) return close()
    if ((tab === 'opticals' || tab === 'sync') && !document.querySelector('[data-cut-view="' + tab + '"][aria-current="page"]')) return
    // During the morph the same visible video normally stays in the slot.
    // Avoid measuring every video and sorting them at each display refresh.
    const video = destination?.isConnected && destination.matches(target) &&
      !destination.closest('[data-parked]') ? destination : visibleVideo(target)
    if (!video) return
    if (live && video.closest('[data-workspace-slot]') === origin && !enteredSlot && origin?.isConnected) {
      // The tab strip can update before the old page is replaced.
      if (++oldFrames < 6) return
    }
    enteredSlot = true
    destination = video
    const incoming = video.closest<HTMLElement>('[data-picture-version]')?.dataset.pictureVersion
    if (!incoming) return
    if (incoming !== version || (live && source !== video)) {
      source.pause()
      return close()
    }
    if (video.error || (still && !video.paused)) return close()
    if (!captured) return close()
    const dest = (live ? video.closest('[data-stage], [data-review-stage]') : video)?.getBoundingClientRect()
    if (!dest?.width || !dest.height) {
      destination = undefined
      return
    }
    if (firstLayout < 0) firstLayout = now
    if (still && !still.isConnected) document.body.appendChild(still)
    if (still && started < 0) {
      place(mask,dest,false)
      if (!mask.isConnected) document.body.appendChild(mask)
    }
    stable = last && Math.abs(last.width-dest.width)+Math.abs(last.height-dest.height)+
      Math.abs(last.left-dest.left)+Math.abs(last.top-dest.top) < 1 ? stable + 1 : 0
    last = dest
    if (started < 0) {
      // A wrapping list or resizing stage can keep moving for seconds.
      // Keep tracking its rect while moving rather than deferring the start.
      if (motion && stable < 1 && now - firstLayout < 40) return
      // Give even short moves several refreshes to accelerate and settle.
      const distance = Math.max(Math.abs(box.left-dest.left), Math.abs(box.top-dest.top),
        Math.abs(box.width-dest.width), Math.abs(box.height-dest.height))
      // Moving the same live element needs no decoder warm-up. Keep the
      // longer cover for transfers between distinct players.
      duration = !motion || distance <= 2 ? 0 : sameHost
        ? Math.min(195, 125 + distance * .22)
        : Math.min(tab === 'changes' ? 225 : 205, 135 + distance * .2)
      previousTick = started = now
      layer.dataset.pictureHandoff = 'moving'
    }
    // A busy first paint can consume most of a short animation. Limit the
    // visual step, never the media clock. Settle immediately after a long
    // interruption, including returning to a previously hidden window.
    elapsed += Math.min(24, Math.max(0, now - previousTick))
    previousTick = now
    const t = duration && now - started < 450 ? Math.min(1, elapsed / duration) : 1
    const ease = t * t * (3 - 2 * t)
    // Advance from the last drawn box so a late list reflow doesn't jump
    // the picture by the full change in destination halfway through.
    const step = ease >= 1 ? 1 : (ease - previousEase) / (1 - previousEase)
    previousEase = ease
    const mix = (a: number,b: number) => a + (b-a) * step
    current = new DOMRect(mix(current.left,dest.left),mix(current.top,dest.top),
      mix(current.width,dest.width),mix(current.height,dest.height))
    place(layer,current,live)
    if (mask.isConnected) place(mask,dest,false)
    if (t < 1) return
    if (movedAt < 0) movedAt = now
    // A late table reflow can resize the stage at the end of the move.
    // Follow the actual stage until stable before dropping fixed positioning.
    if (live && stable < 2 && now - movedAt < 120) return
    if (still) {
      // Swap only after the destination is stable to avoid a brightness dip.
      ready = !video.seeking && video.readyState >= 2 && stable >= 2 ? ready+1 : 0
      if (ready < 3) return
    } else if (transferring && transferredUrl(video)) return
    close()
    // Bounded local timings for comparing tools in Web Inspector. No media IDs.
    try {
      for (const [phase, start, end] of [
        ['wait', clickedAt, firstLayout], ['settle', firstLayout, started], ['move', started, movedAt], ['ready', movedAt, now], ['total', clickedAt, now],
      ] as const) {
        const name = 'workspace.' + tab + '.' + phase
        performance.clearMeasures(name)
        performance.measure(name, {start, end})
      }
    } catch { /* User Timing Level 3 unavailable */ }
  }
  raf = requestAnimationFrame(tick)
}
