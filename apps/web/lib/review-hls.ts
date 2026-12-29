import Hls, { type BufferAppendingData, type HlsListeners } from 'hls.js'
import { hasOffsets } from './shot-fence'

// On FreeFrame's older, signed-CTS fMP4 ladder the video follows the
// playlist clock, but AAC can begin before a segment's first keyframe.
// When opening there hls.js treats the audio lead as a timestamp origin
// and shifts both tracks later. Preserve the same zero origin as segment 0.
export function usesVideoOrigin({ type, parent, frag, offset, data }: BufferAppendingData) {
  return type === 'audiovideo' && parent === 'main' && frag.cc === 0 &&
    typeof frag.sn === 'number' && offset !== undefined && offset > 0 && offset < 0.15 &&
    hasOffsets(data, true)
}

// The buffer controller consumes the offset synchronously before any
// application event listener runs. Only change the append metadata.
export class ReviewHls extends Hls {
  override trigger<E extends keyof HlsListeners>(event: E, payload: Parameters<HlsListeners[E]>[1]): boolean {
    if (event === Hls.Events.BUFFER_APPENDING && usesVideoOrigin(payload as BufferAppendingData)) {
      return super.trigger(event, { ...payload, offset: 0 })
    }
    return super.trigger(event, payload)
  }
}
