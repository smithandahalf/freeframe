import type { BufferAppendingData } from 'hls.js'
import { expect, it } from 'vitest'
import { ReviewHls, audioOnlyLead, coversJoin, usesVideoOrigin } from '../review-hls'

function fragment(version = 1, flags = 0x0a05) {
  const data = new Uint8Array([
    0,0,0,32, 109,111,111,102,
    0,0,0,24, 116,114,97,102,
    0,0,0,16, 116,114,117,110, version,0,flags >> 8,flags & 255, 0,0,0,48,
  ])
  return { type: 'audiovideo', parent: 'main', frag: { cc: 0, sn: 1 }, offset: 0.058667, data } as BufferAppendingData
}

it('preserves the original video clock for a midstream open with signed offsets and leading audio', () => {
  expect(usesVideoOrigin(fragment())).toBe(true)
  expect(usesVideoOrigin(fragment(1, 0x0205))).toBe(false)
  expect(usesVideoOrigin(fragment(0))).toBe(false)
  for (const offset of [undefined, -0.04, 0, 0.5]) expect(usesVideoOrigin({...fragment(), offset})).toBe(false)
  expect(usesVideoOrigin({...fragment(), type: 'video'})).toBe(false)
  const discontinuity = fragment()
  discontinuity.frag.cc = 1
  expect(usesVideoOrigin(discontinuity)).toBe(false)
})

it('recovers only seeks into the audio lead of a known signed video join', () => {
  const join = 2.002
  const ranges = { length: 2, start: (i:number) => i ? 1.92 : 0, end: (i:number) => i ? 12 : 1 }
  const joins = new Set([join])
  for (const f of [46,47]) expect(audioOnlyLead(ranges, (f+0.5)*1001/24000, joins)).toBe(true)
  for (const t of [0,1.9,join,2.01,10]) expect(audioOnlyLead(ranges,t,joins)).toBe(false)
  expect(audioOnlyLead(ranges,1.95,new Set())).toBe(false)
  expect(audioOnlyLead({...ranges,start:()=>0},1.95,joins)).toBe(false)
})

it('protects only complete joins and allows missing, trimmed and evicted segments to reload', () => {
  const ranges = { length: 1, start: () => 0, end: () => 4.004 }
  expect(coversJoin(ranges,2.002,4.004)).toBe(true)
  expect(coversJoin(ranges,0,2.002)).toBe(false)
  expect(coversJoin({...ranges,start:()=>1.92},2.002,4.004)).toBe(false)
  expect(coversJoin({...ranges,end:()=>3.98},2.002,4.004)).toBe(false)
})

it('keeps both pictures at an adaptive switch when audio ends before the video', () => {
  const hls = new ReviewHls({ autoStartLoad: false })
  const { BUFFER_APPENDING, FRAG_BUFFERED, BUFFER_FLUSHING } = ReviewHls.Events
  let end = 3.925333
  const buffered = { length: 1, start: () => 0, end: () => end }
  Object.defineProperty(hls, 'media', { value: { buffered }, configurable: true })
  const append = fragment()
  Object.assign(append.frag, { type: 'main', playlistOffset: 2.002, duration: 2.002 })
  Object.assign(append, { chunkMeta: { partial: false } })
  const upgrade = { ...append, frag: Object.assign(fragment().frag, append.frag, { level: 2 }) }
  const seen: number[] = []
  // Observe the appending event without attaching a browser MediaSource.
  // Only the ReviewHls handlers can consume these synthetic events.
  for (const event of [FRAG_BUFFERED, BUFFER_FLUSHING] as const) {
    const review = hls.listeners(event).at(-1)!
    hls.removeAllListeners(event)
    hls.on(event, review)
  }
  hls.removeAllListeners(BUFFER_APPENDING)
  hls.on(BUFFER_APPENDING, (_, d) => seen.push(d.frag.level))
  try {
    hls.trigger(BUFFER_APPENDING, append)
    // hls.js replaces the playlist duration with measured track timing.
    append.frag.duration += 1/300
    hls.trigger(FRAG_BUFFERED, append as unknown as import('hls.js').FragBufferedData)
    hls.trigger(BUFFER_APPENDING, upgrade)
    expect(seen).toHaveLength(1)
    upgrade.frag.duration += .2
    hls.trigger(BUFFER_APPENDING, upgrade)
    expect(seen.pop()).toBe(2)
    upgrade.frag.duration -= .2
    upgrade.frag.sn = 2
    hls.trigger(BUFFER_APPENDING, upgrade)
    expect(seen.pop()).toBe(2)
    upgrade.frag.sn = 1
    end -= 0.025
    hls.trigger(BUFFER_APPENDING, upgrade)
    expect(seen).toHaveLength(2)
    end += 0.025
    hls.trigger(BUFFER_FLUSHING, { startOffset: 0, endOffset: Infinity, type: null })
    hls.trigger(BUFFER_APPENDING, upgrade)
    expect(seen).toHaveLength(3)
  } finally {
    Reflect.deleteProperty(hls, 'media')
    hls.destroy()
  }
})

it('distinguishes a stale prior blob from AirPlay and actual source changes', () => {
  const hls = new ReviewHls({ autoStartLoad: false })
  const media = document.createElement('video')
  media.src = 'blob:prior'
  const attached = ReviewHls.Events.MEDIA_ATTACHED
  const observe = hls.listeners(attached).at(-1)!
  const control = (hls as unknown as { bufferController: {
    media: HTMLMediaElement | null
    _objectUrl: string | null
    isMediaSourceReplaced: () => boolean
  } }).bufferController
  try {
    observe(attached, { media })
    control.media = media
    control._objectUrl = media.src = 'blob:replacement'
    Object.defineProperty(media, 'currentSrc', { configurable: true, value: 'blob:prior' })
    expect(control.isMediaSourceReplaced()).toBe(false)
    // A decoder assigned before the last reset never reached MEDIA_ATTACHED.
    const attaching = ReviewHls.Events.MEDIA_ATTACHING
    hls.listeners(attaching).at(-1)!(attaching, { media })
    control._objectUrl = media.src = 'blob:third'
    Object.defineProperty(media, 'currentSrc', { configurable: true, value: 'blob:replacement' })
    expect(control.isMediaSourceReplaced()).toBe(false)
    const alternate = document.createElement('source')
    media.append(alternate)
    expect(control.isMediaSourceReplaced()).toBe(true)
    alternate.remove()
    media.src = 'blob:other'
    expect(control.isMediaSourceReplaced()).toBe(true)
    media.src = 'blob:third'
    Object.defineProperty(media, 'currentSrc', { value: 'blob:unrelated' })
    expect(control.isMediaSourceReplaced()).toBe(true)
  } finally {
    control.media = null
    control._objectUrl = null
    hls.destroy()
  }
})
