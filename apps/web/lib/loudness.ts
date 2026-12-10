/**
 * Loudness maths for the player's audio meters (ITU-R BS.1770-4 / EBU R128).
 *
 * The meters feed K-weighted mean squares in; these helpers turn them into
 * LUFS with the standard channel weights and the two-stage gate for the
 * integrated figure. Kept pure so they can be tested without audio.
 */

export const LUFS_FLOOR = -70

/** BS.1770 channel weights for the usual layouts; LFE is left out. */
export function channelWeights(count: number): number[] {
  if (count === 6) return [1, 1, 1, 0, 1.41, 1.41] // L R C LFE Ls Rs
  return Array.from({ length: count }, () => 1)
}

export function channelLabels(count: number): string[] {
  if (count === 1) return ['M']
  if (count === 2) return ['L', 'R']
  if (count === 6) return ['L', 'R', 'C', 'LFE', 'Ls', 'Rs']
  return Array.from({ length: count }, (_, i) => String(i + 1))
}

/** Loudness of one block from its per-channel K-weighted mean squares. */
export function blockLoudness(meanSquares: number[], weights = channelWeights(meanSquares.length)): number {
  let sum = 0
  meanSquares.forEach((ms, i) => {
    sum += (weights[i] ?? 1) * ms
  })
  return sum > 0 ? -0.691 + 10 * Math.log10(sum) : -Infinity
}

const energy = (lufs: number) => Math.pow(10, (lufs + 0.691) / 10)
const toLufs = (e: number) => (e > 0 ? -0.691 + 10 * Math.log10(e) : -Infinity)

/** Mean loudness of several blocks (by energy, not by averaging dB). */
export function meanLoudness(blocks: number[]): number {
  const finite = blocks.filter((b) => Number.isFinite(b))
  if (!finite.length) return -Infinity
  return toLufs(finite.reduce((s, b) => s + energy(b), 0) / finite.length)
}

/** Integrated loudness: absolute gate at -70 LUFS, then relative gate 10 LU
 *  below the mean of what passed. Blocks are 400 ms momentary values. */
export function integratedLoudness(blocks: number[]): number {
  const abs = blocks.filter((b) => b > LUFS_FLOOR)
  if (!abs.length) return -Infinity
  const gate = meanLoudness(abs) - 10
  return meanLoudness(abs.filter((b) => b > gate))
}

export function toDb(amplitude: number): number {
  return amplitude > 0 ? 20 * Math.log10(amplitude) : -Infinity
}

/**
 * Highest true peak in a buffer, by 4x oversampling with a windowed-sinc
 * interpolator (BS.1770 Annex 2 style). Catches inter-sample overs that a
 * plain sample peak misses.
 */
const PHASES = 4
const TAPS = 12 // per phase
const FIR: number[][] = (() => {
  const half = TAPS / 2
  const out: number[][] = []
  for (let p = 0; p < PHASES; p++) {
    const frac = p / PHASES
    const taps: number[] = []
    for (let k = -half + 1; k <= half; k++) {
      const x = k - frac
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
      const w = 0.5 + 0.5 * Math.cos((Math.PI * x) / half) // Hann
      taps.push(sinc * w)
    }
    out.push(taps)
  }
  return out
})()

export function truePeak(buf: Float32Array): number {
  const half = TAPS / 2
  let peak = 0
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i])
    if (a > peak) peak = a
  }
  for (let i = half; i < buf.length - half; i++) {
    for (let p = 1; p < PHASES; p++) {
      const taps = FIR[p]
      let s = 0
      for (let t = 0; t < TAPS; t++) s += taps[t] * buf[i - half + 1 + t]
      const a = Math.abs(s)
      if (a > peak) peak = a
    }
  }
  return peak
}
