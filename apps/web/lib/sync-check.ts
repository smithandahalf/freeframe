'use client'

/**
 * Picture sync check (fork). Where the AAF says a shot starts there's a
 * cut in the picture. Around each of a handful of those, look at the frames
 * either side (tiny greyscale copies) and find where the picture actually
 * changes. If it changes a frame later than the AAF says, the picture runs
 * a frame late, whatever the reason (export, encoder delay, timecode).
 */

export interface SyncResult {
  /** Frames the picture runs late (+) or early (-); null: couldn't tell. */
  frames: number | null
  /** Cuts that gave a clear answer, and how many agreed. */
  checked: number
  agreed: number
}

const W = 48
const H = 27
const SPAN = 5

function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      v.removeEventListener('seeked', onSeeked)
      resolve()
    }
    const onSeeked = () => {
      const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback
      if (rvfc) rvfc.call(v, () => finish())
      else setTimeout(finish, 60)
      setTimeout(finish, 1500)
    }
    v.addEventListener('seeked', onSeeked)
    v.currentTime = t
    setTimeout(finish, 6000)
  })
}

function grab(v: HTMLVideoElement, ctx: CanvasRenderingContext2D): Float32Array | null {
  try {
    ctx.drawImage(v, 0, 0, W, H)
    const d = ctx.getImageData(0, 0, W, H).data
    const out = new Float32Array(W * H)
    for (let i = 0; i < out.length; i++) out[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]
    return out
  } catch {
    return null // a tainted canvas: no answer
  }
}

function diff(a: Float32Array, b: Float32Array) {
  let s = 0
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i])
  return s / a.length
}

/**
 * `cuts`: where shots start, in seconds of the video for the first frame of
 * each (as the trackers compute it, before any offset). Checks up to
 * `limit` of them, spread through the cut.
 */
export async function checkSync(
  v: HTMLVideoElement,
  cuts: number[],
  fps: number,
  limit = 8,
  isCancelled: () => boolean = () => false,
): Promise<SyncResult> {
  const f = 1 / (fps || 24)
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return { frames: null, checked: 0, agreed: 0 }
  const sorted = Array.from(new Set(cuts.map((c) => Math.round(c / f)))).sort((a, b) => a - b)
  const step = Math.max(1, Math.floor(sorted.length / limit))
  const picks = sorted.filter((_, i) => i % step === 0).slice(0, limit)
  const votes: number[] = []
  const wasMuted = v.muted
  v.muted = true
  v.pause()
  for (const frame of picks) {
    if (isCancelled()) break
    // Frames frame-SPAN … frame+SPAN, each sampled mid-frame.
    const lumas: (Float32Array | null)[] = []
    for (let k = -SPAN; k <= SPAN; k++) {
      await seek(v, Math.max(0, (frame + k) * f + f / 2))
      if (isCancelled()) break
      lumas.push(grab(v, ctx))
    }
    if (lumas.length !== 2 * SPAN + 1 || lumas.some((l) => !l)) continue
    // d[j]: change from frame j-1 to frame j, for j = -SPAN+1 … SPAN.
    const d: number[] = []
    for (let j = 1; j < lumas.length; j++) d.push(diff(lumas[j - 1]!, lumas[j]!))
    let best = 0
    for (let j = 1; j < d.length; j++) if (d[j] > d[best]) best = j
    const sorted2 = [...d].sort((a, b) => b - a)
    // A clear cut: the biggest change well above the rest.
    if (sorted2[0] < 8 || sorted2[0] < 2.5 * (sorted2[1] || 0.001)) continue
    votes.push(best + 1 - SPAN)
  }
  v.muted = wasMuted
  if (!votes.length) return { frames: null, checked: 0, agreed: 0 }
  const counts = new Map<number, number>()
  for (const x of votes) counts.set(x, (counts.get(x) ?? 0) + 1)
  const [frames, agreed] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
  const sure = votes.length >= 3 && agreed / votes.length >= 0.6
  return { frames: sure ? frames : null, checked: votes.length, agreed }
}
