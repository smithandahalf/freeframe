import type { BufferAppendingData } from 'hls.js'
import { expect, it } from 'vitest'
import { usesVideoOrigin } from '../review-hls'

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
