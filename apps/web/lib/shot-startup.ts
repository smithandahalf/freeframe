// One opening per click. Replays and loops must not overwrite its measurement.
export type ShotStartup = {
  seek: () => void
  shown: () => void
  summary: () => string
}

export function shotStartup(clicked = performance.now()): ShotStartup {
  const selected = performance.now()
  if (clicked <= 0 || clicked > selected) clicked = selected
  let seeking: number | undefined
  let shown: number | undefined
  const ms = (n: number) => Math.round(n) + ' ms'
  return {
    seek() { seeking ??= performance.now() },
    shown() { shown ??= performance.now() },
    summary() {
      if (shown === undefined) return "First frame not recorded"
      const end = shown
      return [
        ms(end - clicked) + " to first frame",
        ...(selected - clicked > 1 ? [ms(selected - clicked) + ' click delay'] : []),
        ms((seeking ?? end) - selected) + ' setup',
        ...(seeking !== undefined ? [ms(end - seeking) + ' seek and frame check'] : []),
      ].join(' · ')
    },
  }
}

// A page stalled by the tool switch may deliver both initial refreshes
// hundreds of milliseconds apart. Let it paint one timely refresh before
// starting the audio clock. Never wait indefinitely for a slow display.
export function shotOpeningReady(elapsed: number, gap: number, wait: number, frameMs: number) {
  return elapsed >= wait && (gap <= Math.max(34, frameMs) || elapsed >= wait + 150)
}
