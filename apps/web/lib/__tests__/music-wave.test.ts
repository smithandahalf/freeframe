import { expect, it, vi } from 'vitest'
import { musicBytes, wavPreview } from '../music-wave'
import { loadMusic, musicKey } from '../music-solo'

function wav(bits = 16) {
  const stride = bits / 8 * 2
  const bytes = new Uint8Array(44 + 48000 * stride)
  const data = new DataView(bytes.buffer)
  data.setUint32(0, 0x52494646)
  data.setUint32(4, bytes.length - 8, true)
  data.setUint32(8, 0x57415645)
  data.setUint32(12, 0x666d7420)
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true)
  data.setUint16(22, 2, true)
  data.setUint32(24, 48000, true)
  data.setUint32(28, 48000 * stride, true)
  data.setUint16(32, stride, true)
  data.setUint16(34, bits, true)
  data.setUint32(36, 0x64617461)
  data.setUint32(40, bytes.length - 44, true)
  data.setInt16(44 + stride - 2, -16384, true)
  data.setInt16(44 + stride * 24000 + bits / 8 - 2, 8192, true)
  return bytes
}

it.each([16,24,32])('draws partial %i-bit stereo WAVs in their final timeline positions', bits => {
  const bytes = wav(bits)
  expect(wavPreview(bytes, 200, 40)).toBeNull()
  const draw = wavPreview(bytes, 200)!
  expect(draw(45)[0]).toBe(0)
  expect(draw(200)[0]).toBe(0.5)
  expect(draw(200)[100]).toBe(0)
  expect(draw(bytes.length)[100]).toBe(0.25)
})

it('publishes a waveform before the transfer finishes and preserves the exact file', async () => {
  const bytes = wav()
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const res = new Response(new ReadableStream({start(c) { controller = c }}), {headers: {'Content-Length': String(bytes.length)}})
  let preview: Float32Array | undefined
  const result = musicBytes(res, 200, peaks => { preview = peaks })
  controller.enqueue(bytes.slice(0, 8192))
  await vi.waitFor(() => expect(preview?.[0]).toBe(0.5))
  expect(preview?.[100]).toBe(0)
  controller.enqueue(bytes.slice(8192))
  controller.close()
  expect(new Uint8Array(await result).every((v,i) => v === bytes[i])).toBe(true)
})

it('shares a download across cue and song, keeping revisions and slots separate', async () => {
  const fetch = vi.fn().mockResolvedValue({ok: false, status: 404})
  vi.stubGlobal('fetch', fetch)
  try {
    const key = musicKey('a','source','temp','a.wav','r')
    const first = loadMusic(key, 'first')
    const second = loadMusic(musicKey('a','source','temp','a.wav','r'), 'second')
    expect(first).toBe(second)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(key).not.toBe(musicKey('a','source','master','a.wav','r'))
    expect(key).not.toBe(musicKey('a','source','temp','a.wav','next'))
    await expect(first).rejects.toThrow('404')
    await expect(loadMusic(key,'retry')).rejects.toThrow('404')
    expect(fetch).toHaveBeenCalledTimes(2)
  } finally { vi.unstubAllGlobals() }
})
