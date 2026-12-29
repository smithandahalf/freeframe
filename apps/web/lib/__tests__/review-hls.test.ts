import type { BufferAppendingData } from 'hls.js'
import { expect, it } from 'vitest'
import { audioOnlyLead, coversJoin, usesVideoOrigin } from '../review-hls'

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
