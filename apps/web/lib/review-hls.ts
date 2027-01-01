import Hls, { PlaylistLevelType, type FragmentTracker, type BufferAppendingData, type HlsListeners } from 'hls.js'
import { hasOffsets } from './shot-fence'

// On FreeFrame's older, signed-CTS fMP4 ladder the video follows the
// playlist clock, but AAC can begin before a segment's first keyframe.
// When opening there hls.js treats the audio lead as a timestamp origin
// and shifts both tracks later. Preserve the same zero origin as segment 0.
function signedVideo({ type, parent, frag, data }: BufferAppendingData) {
  return type === 'audiovideo' && parent === 'main' && frag.cc === 0 &&
    typeof frag.sn === 'number' &&
    hasOffsets(data, true)
}

export function usesVideoOrigin(d: BufferAppendingData) {
  return d.offset !== undefined && d.offset > 0 && d.offset < 0.15 && signedVideo(d)
}

export function audioOnlyLead(ranges: TimeRanges, time: number, joins: Set<number>) {
  for (let i = 0; i < ranges.length; i++) {
    const start = ranges.start(i)
    if (start <= 0 || time < start || time >= start + 0.15 || time >= ranges.end(i)) continue
    for (const join of joins) {
      if (time < join && join - start < 0.15 && join < ranges.end(i)) return true
    }
  }
  return false
}

// Replacing an already complete B-frame segment in Chromium can discard
// the last two pictures of the preceding segment, even for identical bytes.
// Keep the existing rendition until the next unbuffered segment. Explicit
// quality changes flush the buffer and must always get fresh bytes.
export function coversJoin(ranges: TimeRanges, start: number, end: number) {
  if (!(start > 0 && end > start)) return false
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) < start - 0.15 && ranges.end(i) >= end - 0.001) return true
  }
  return false
}

// A combined buffer reports the shorter track. On signed-CTS film the
// audio can end ~80 ms before the playlist boundary even though all the
// pictures arrived. Remember the observed end only at FRAG_BUFFERED, so
// a later trim cannot be mistaken for the original audio lead.
function bufferedEdge(ranges: TimeRanges, start: number, end: number) {
  if (!(start > 0 && end > start)) return
  for (let i = 0; i < ranges.length; i++) {
    const edge = ranges.end(i)
    if (ranges.start(i) <= start && edge > start && edge >= end - 0.15) return Math.min(edge, end)
  }
}

// The public buffer-controller constructor receives the stream's tracker.
// Keep that reference per player without reaching into streamController.
const trackers = new WeakMap<Hls, FragmentTracker>()

export class ReviewHls extends Hls {
  private readonly joins = new Set<number>()
  private readonly complete = new Map<number, { sn: number; end: number; edge: number }>()
  private signed = new WeakSet<BufferAppendingData['frag']>()

  private readonly clearSegments = () => {
    this.complete.clear()
    this.signed = new WeakSet()
  }
  private recovering = false

  // Combined SourceBuffers in Chromium can report buffered audio before
  // the first decoded picture. hls.js then never asks for the previous
  // segment. Reopen at the requested clock with the current quality policy.
  private readonly checkJoin = () => {
    const v = this.media
    if (!v || this.recovering || !v.paused || !this.joins.size) return
    if (audioOnlyLead(v.buffered, v.currentTime, this.joins)) {
      this.recovering = true
      this.currentLevel = this.manualLevel
    }
  }

  forgetTrimmed(end: number) {
    // hls.js allows 200 ms of padding when detecting eviction. Invalidate
    // only the fragment crossing Out so even a single lost frame reloads.
    trackers.get(this)?.removeFragmentsInRange(end, end + 1e-6, PlaylistLevelType.MAIN)
  }

  constructor(...args: ConstructorParameters<typeof Hls>) {
    // sourceclose can fire again before resource selection catches up with
    // the replacement blob. Keep a bounded history per element, including
    // decoders replaced before they could signal MEDIA_ATTACHED.
    const owned = new WeakMap<HTMLMediaElement, string[]>()
    const remember = (media: HTMLMediaElement, url: string | null) => {
      if (!url?.startsWith('blob:')) return
      const recent = owned.get(media) ?? []
      if (recent[0] !== url) owned.set(media, [url, ...recent.slice(0, 3)])
    }
    let assigned: ((media: HTMLMediaElement) => void) | undefined
    const Base = args[0]?.bufferController ?? Hls.DefaultConfig?.bufferController
    super(Base ? {
      ...args[0],
      bufferController: class extends Base {
        constructor(hls: Hls, tracker: FragmentTracker) {
          super(hls, tracker)
          trackers.set(hls, tracker)
          // hls.js has no public hook for its replacement check. Keep the
          // original behavior for unknown controllers and alternate sources.
          const controller = this as unknown as {
            media?: HTMLMediaElement
            _objectUrl?: string
            isMediaSourceReplaced?: (url?: string) => boolean
          }
          assigned = media => {
            const url = media.getAttribute('src')
            if (media === controller.media && url === controller._objectUrl) remember(media, url)
          }
          const original = controller.isMediaSourceReplaced
          if (typeof original === 'function') {
            controller.isMediaSourceReplaced = (url = controller._objectUrl) => {
              const media = controller.media
              if (media && url?.startsWith('blob:') &&
                  url === controller._objectUrl && url !== media.currentSrc &&
                  owned.get(media)?.includes(media.currentSrc) && media.getAttribute('src') === url &&
                  !media.srcObject && !media.querySelector('source')) return false
              return original.call(controller, url)
            }
          }
        }
      },
    } : args[0])
    this.on(Hls.Events.MEDIA_ATTACHING, (_, { media }) => assigned?.(media))
    this.on(Hls.Events.MEDIA_ATTACHED, (_, { media }) => {
      const url = media.getAttribute('src')
      remember(media, url)
      media.addEventListener('seeking', this.checkJoin)
    })
    this.on(Hls.Events.MEDIA_DETACHING, () => {
      this.media?.removeEventListener('seeking', this.checkJoin)
      this.clearSegments()
      this.recovering = false
    })
    this.on(Hls.Events.BUFFER_FLUSHING, this.clearSegments)
    this.on(Hls.Events.BUFFER_RESET, this.clearSegments)
    this.on(Hls.Events.MANIFEST_LOADING, () => { this.joins.clear(); this.clearSegments(); this.recovering = false })
    this.on(Hls.Events.FRAG_BUFFERED, (_, { frag, part }) => {
      if (frag.type !== 'main' || typeof frag.sn !== 'number') return
      this.recovering = false
      if (part || frag.gap || !this.media || !this.signed.delete(frag)) return
      const start = frag.playlistOffset
      const end = start + frag.duration
      const edge = bufferedEdge(this.media.buffered, start, end)
      if (edge !== undefined) this.complete.set(start, { sn: frag.sn, end, edge })
    })
  }

  override trigger<E extends keyof HlsListeners>(event: E, payload: Parameters<HlsListeners[E]>[1]): boolean {
    if (event === Hls.Events.BUFFER_APPENDING) {
      const d = payload as BufferAppendingData
      if (signedVideo(d)) {
        const start = d.frag.playlistOffset
        if (start > 0) this.joins.add(start)
        const prior = this.complete.get(start)
        if (!d.part && !d.chunkMeta.partial) {
          // hls.js revises duration after parsing track timestamps. Match the
          // playlist start and sequence exactly, allowing the same track skew
          // as bufferedEdge. Keep the stricter eviction check on actual bytes.
          if (prior && prior.sn === d.frag.sn && Math.abs(prior.end - (start + d.frag.duration)) <= 0.15 &&
              this.autoLevelEnabled &&
              this.media && coversJoin(this.media.buffered, start, prior.edge)) return true
          this.signed.add(d.frag)
        }
        // The buffer controller consumes the offset before app listeners run.
        if (usesVideoOrigin(d)) return super.trigger(event, { ...payload, offset: 0 })
      }
    }
    return super.trigger(event, payload)
  }
}
