/**
 * Live Room ducking (fork): turn the program feed down while someone talks.
 *
 * Runs in each listener's browser. It measures the level of every other
 * person's camera audio and, while any of them is above a speaking
 * threshold, lowers the program video's volume to `level`; when they stop,
 * it holds briefly and then eases back up. You never hear your own voice
 * from the room, so your microphone plays no part in your own ducking; the
 * people you talk to duck for you in their browsers.
 */
import * as React from 'react'

/** RMS above which a voice counts as speaking (about -34 dBFS). */
const SPEAKING_RMS = 0.02
const HOLD_MS = 600
/** Volume change per tick (every 50 ms): fast down, slower up. */
const ATTACK = 0.35
const RELEASE = 0.06

interface Meter {
  stream: MediaStream
  source: MediaStreamAudioSourceNode
  analyser: AnalyserNode
  buf: Float32Array<ArrayBuffer>
}

/** The program feed's video element, marked by the room view. Looked up
 * rather than passed in, so the hook never writes through a caller's ref. */
function programVideo(): HTMLVideoElement | null {
  // While switching quality, the next feed connects alongside, hidden: the
  // one on screen is the one not inside an aria-hidden layer.
  const all = Array.from(document.querySelectorAll<HTMLVideoElement>('video[data-live-program]'))
  return all.find((v) => !v.closest('[aria-hidden="true"]')) ?? all[0] ?? null
}

export function useDucking({
  enabled,
  level,
  voices,
}: {
  enabled: boolean
  /** Program volume while someone speaks, 0–1. */
  level: number
  /** Everyone else's incoming camera streams, by path. */
  voices: Map<string, MediaStream>
}): boolean {
  const ctxRef = React.useRef<AudioContext | null>(null)
  const metersRef = React.useRef(new Map<string, Meter>())
  const [ducking, setDucking] = React.useState(false)

  // Keep a meter per voice stream; drop the ones that left.
  React.useEffect(() => {
    if (!enabled) return
    if (!ctxRef.current) {
      try {
        ctxRef.current = new AudioContext()
      } catch {
        return
      }
    }
    const ctx = ctxRef.current
    ctx.resume().catch(() => {})
    const meters = metersRef.current
    for (const [path, stream] of voices) {
      const have = meters.get(path)
      if (have && have.stream === stream) continue
      have?.source.disconnect()
      if (stream.getAudioTracks().length === 0) continue
      try {
        const source = ctx.createMediaStreamSource(stream)
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 512
        source.connect(analyser) // measured only, never played through here
        meters.set(path, { stream, source, analyser, buf: new Float32Array(analyser.fftSize) })
      } catch {
        // A stream with no live audio yet: picked up on the next change.
      }
    }
    for (const [path, m] of meters) {
      if (!voices.has(path)) {
        m.source.disconnect()
        meters.delete(path)
      }
    }
  }, [enabled, voices])

  // The level loop.
  React.useEffect(() => {
    if (!enabled) {
      const el = programVideo()
      if (el) el.volume = 1
      return
    }
    let lastVoice = 0
    let volume = programVideo()?.volume ?? 1
    let wasDucking = false
    const timer = setInterval(() => {
      let speaking = false
      for (const m of metersRef.current.values()) {
        m.analyser.getFloatTimeDomainData(m.buf)
        let sum = 0
        for (let i = 0; i < m.buf.length; i++) sum += m.buf[i] * m.buf[i]
        if (Math.sqrt(sum / m.buf.length) > SPEAKING_RMS) {
          speaking = true
          break
        }
      }
      const now = performance.now()
      if (speaking) lastVoice = now
      const duck = now - lastVoice < HOLD_MS
      const target = duck ? level : 1
      volume += (target - volume) * (target < volume ? ATTACK : RELEASE)
      if (Math.abs(target - volume) < 0.005) volume = target
      const el = programVideo()
      if (el) el.volume = Math.min(1, Math.max(0, volume))
      if (duck !== wasDucking) {
        wasDucking = duck
        setDucking(duck)
      }
    }, 50)
    return () => {
      clearInterval(timer)
      const el = programVideo()
      if (el) el.volume = 1
    }
  }, [enabled, level])

  // Close the audio context with the room.
  React.useEffect(
    () => () => {
      for (const m of metersRef.current.values()) m.source.disconnect()
      metersRef.current.clear()
      ctxRef.current?.close().catch(() => {})
      ctxRef.current = null
    },
    [],
  )

  return enabled && ducking
}
