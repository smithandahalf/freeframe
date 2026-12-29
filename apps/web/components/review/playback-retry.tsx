'use client'

export function PlaybackRetry({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="status" className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/80 p-2 text-center text-sm text-white">
      <p>{message}</p>
      <button type="button" className="rounded-lg bg-white/15 px-3 py-1.5 hover:bg-white/25"
        onClick={event => { event.stopPropagation(); retry() }}>Retry playback</button>
    </div>
  )
}
