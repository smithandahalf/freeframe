import { afterEach, describe, expect, it, vi } from 'vitest'
import { expiresAt, stillGood } from '@/lib/stream-expiry'

const jwt = (body: object) => `h.${btoa(JSON.stringify(body)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.s`

afterEach(() => vi.restoreAllMocks())

describe('expiresAt', () => {
  it('a presigned file: when it was signed, plus how long for', () => {
    expect(expiresAt('https://nas.test/b/film.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=20261222T170000Z&X-Amz-Expires=3600&X-Amz-Signature=ab')).toBe(Date.UTC(2026, 11, 22, 18))
  })
  it('the older kind of signature', () => {
    expect(expiresAt('https://nas.test/b/film.mp4?AWSAccessKeyId=k&Signature=s&Expires=1800000000')).toBe(1_800_000_000_000)
  })
  it("a stream: its token's expiry, on a relative address too", () => {
    expect(expiresAt(`/stream/hls/master.m3u8?token=${jwt({ sub: 'hls', pfx: 'é/ü?>', exp: 1_800_000_000 })}`)).toBe(1_800_000_000_000)
  })
  it("one that doesn't say, or says nonsense: not known", () => {
    for (const u of ['https://nas.test/a.mp4', '/x?token=abc', '/x?token=a.%25%25.c', '/x?X-Amz-Date=20261222T170000Z', '/x?X-Amz-Date=soon&X-Amz-Expires=3600', '']) expect(expiresAt(u)).toBeNull()
  })
})

it('stillGood: not in its last two minutes, not when it has run out, not when it is not known', () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_000_000_000)
  expect(stillGood(1_000_000_000 + 3 * 60_000)).toBe(true)
  expect(stillGood(1_000_000_000 + 60_000)).toBe(false)
  expect(stillGood(999_999_999)).toBe(false)
  expect(stillGood(null)).toBe(false)
})
