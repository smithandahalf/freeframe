/**
 * A film's data without its sound (fork, being tried in the preview): for the
 * silent players that take turns (lib/twin-relay). In Safari's engine a player
 * with a sound track starts and keeps time by the sound output even when it's
 * silent; and with the track merely switched off its picture stopped at the
 * next segment (Mac Studio, 25 Dec). So it's never given any.
 *
 * Our films are fragmented MP4 with both in each segment. The sound's boxes are
 * renamed `free`, in place: nothing moves, so every offset still holds, and the
 * samples stay in the data unread. Anything else (older, MPEG-TS) is left as
 * it is.
 */
const CONTAINERS = new Set(['moov', 'mvex', 'moof', 'mdia'])

const name = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3])

/** The boxes in [from, to): their names, bodies and ends. */
function boxes(b: Uint8Array, v: DataView, from: number, to: number) {
  const out: { type: string; at: number; body: number; end: number }[] = []
  let at = from
  while (at + 8 <= to) {
    let size = v.getUint32(at)
    let body = at + 8
    if (size === 1 && at + 16 <= to) {
      size = v.getUint32(at + 8) * 2 ** 32 + v.getUint32(at + 12)
      body = at + 16
    } else if (size === 0) size = to - at
    if (size < 8 || at + size > to) break
    out.push({ type: name(b, at + 4), at, body, end: at + size })
    at += size
  }
  return out
}

/** Takes the sound out of a segment; `sound` keeps its track numbers from the
 *  film's first (init) segment for the ones after. True if there was any. */
export function withoutSound(data: ArrayBuffer, sound: Set<number>): boolean {
  const b = new Uint8Array(data)
  const v = new DataView(data)
  let found = false
  const free = (at: number) => {
    b.set([0x66, 0x72, 0x65, 0x65], at + 4)
    found = true
  }
  const walk = (from: number, to: number) => {
    for (const x of boxes(b, v, from, to)) {
      if (x.type === 'trak') {
        const inside = boxes(b, v, x.body, x.end)
        const mdia = inside.find((y) => y.type === 'mdia')
        const hdlr = mdia && boxes(b, v, mdia.body, mdia.end).find((y) => y.type === 'hdlr')
        const tkhd = inside.find((y) => y.type === 'tkhd')
        if (hdlr && tkhd && name(b, hdlr.body + 8) === 'soun') {
          sound.add(v.getUint32(tkhd.body + (b[tkhd.body] === 1 ? 20 : 12)))
          free(x.at)
        }
      } else if (x.type === 'traf') {
        const tfhd = boxes(b, v, x.body, x.end).find((y) => y.type === 'tfhd')
        if (tfhd && sound.has(v.getUint32(tfhd.body + 4))) free(x.at)
      } else if ((x.type === 'trex' || x.type === 'sidx') && sound.has(v.getUint32(x.body + 4))) free(x.at)
      else if (CONTAINERS.has(x.type)) walk(x.body, x.end)
    }
  }
  walk(0, b.length)
  return found
}
