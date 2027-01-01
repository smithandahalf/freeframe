// Preview PCM while the same bytes are still arriving for decodeAudioData.
// Only read complete sample frames. Unfamiliar WAV layouts use the final decode.
export function wavPreview(bytes: Uint8Array, rate: number, available = bytes.length) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (v.byteLength < 12 || v.getUint32(0) !== 0x52494646 || v.getUint32(8) !== 0x57415645) return null
  let channels = 0, sampleRate = 0, stride = 0, size = 0
  for (let i = 12; i + 8 <= available;) {
    const tag = v.getUint32(i)
    const length = v.getUint32(i + 4, true)
    i += 8
    if (tag === 0x666d7420) {
      if (length < 16 || i + length > available || v.getUint16(i, true) !== 1) return null
      channels = v.getUint16(i + 2, true)
      sampleRate = v.getUint32(i + 4, true)
      stride = v.getUint16(i + 12, true)
      size = v.getUint16(i + 14, true) / 8
      if (![2,3,4].includes(size) || !channels || channels > 8 || stride !== channels * size || sampleRate < 8000) return null
    } else if (tag === 0x64617461 && stride) {
      const count = Math.ceil(length * rate / (sampleRate * stride))
      if (!count || count > 2_000_000 || i + length > bytes.length) return null
      const peaks = new Float32Array(count)
      const start = i
      let pos = start
      return (received: number) => {
        const end = Math.min(start + length, received)
        for (; pos + stride <= end; pos += stride * 4) {
          const bin = Math.floor((pos - start) * rate / (stride * sampleRate))
          for (let offset = pos; offset < pos + stride; offset += size) {
            // Most significant signed 16 bits of each little-endian sample.
            peaks[bin] = Math.max(peaks[bin], Math.abs(v.getInt16(offset + size - 2, true)) / 32768)
          }
        }
        return peaks
      }
    }
    i += length + length % 2
  }
  return null
}

export async function musicBytes(res: Response, rate: number, publish: (peaks: Float32Array) => void) {
  const length = Number(res.headers?.get('Content-Length'))
  if (!res.body || !Number.isSafeInteger(length) || length < 65536 || length > 192 * 1024 * 1024 ||
      res.headers.get('Content-Encoding')) return res.arrayBuffer()
  const bytes = new Uint8Array(length)
  const reader = res.body.getReader()
  let offset = 0, last = -Infinity
  let draw: ReturnType<typeof wavPreview> = null
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (offset + value.length > length) {
      await reader.cancel()
      throw new Error('Unexpected audio file size')
    }
    bytes.set(value, offset)
    offset += value.length
    if (offset < 44 || performance.now() - last < 120) continue
    last = performance.now()
    draw ??= wavPreview(bytes, rate, offset)
    if (draw) publish(draw(offset).slice())
  }
  if (offset !== length) throw new Error('Incomplete audio file')
  return bytes.buffer
}
