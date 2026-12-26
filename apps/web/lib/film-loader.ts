/**
 * hls.js segment loaders for the players of one pane that play the same film
 * (fork): they share what's fetched through `lib/film-pieces.ts`.
 */
import Hls, { type FragmentLoaderConstructor, type LoaderCallbacks, type LoaderConfiguration, type LoaderContext } from 'hls.js'
import { withoutSound } from '@/lib/without-sound'
import type { FilmPieces } from '@/lib/film-pieces'

const nameOf = (c: LoaderContext) => `${c.url.split('?')[0]} ${c.rangeStart ?? ''}-${c.rangeEnd ?? ''}`
const startOf = (c: LoaderContext) => (c as LoaderContext & { frag?: { start?: number } }).frag?.start || 0

/** For a further player: what's kept, or being fetched, before fetching. With
 *  `told`, without its sound, saying so once it has found any. */
export function sharing(pieces: FilmPieces, told: (() => void) | null): FragmentLoaderConstructor {
  const sound = new Set<number>()
  const Base = Hls.DefaultConfig.loader
  return class extends Base {
    /** What this one is fetching for all, until it's told how that went. */
    private mine: string | null = null
    private stop: (() => void) | null = null
    private over = false

    load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
      const name = nameOf(context)
      const start = startOf(context)
      const strip = (data: unknown) => {
        if (told && data instanceof ArrayBuffer && withoutSound(data, sound)) told()
      }
      const done = (data: ArrayBuffer | null) => {
        if (this.mine === null) return
        this.mine = null
        pieces.done(name, start, data)
      }
      const go = () => {
        this.stop = null
        if (this.over) return
        const data = pieces.take(name, start)
        if (data) {
          const now = performance.now()
          Object.assign(this.stats.loading, { start: now, first: now, end: now })
          this.stats.loaded = this.stats.total = data.byteLength
          strip(data)
          callbacks.onSuccess({ url: context.url, data, code: 200 }, this.stats, context, null)
          return
        }
        if (!pieces.claim(name, start)) {
          this.wait(pieces.wait(name, go), () => callbacks.onAbort?.(this.stats, context, null))
          return
        }
        this.mine = name
        this.release = () => done(null)
        super.load(context, config, {
          ...callbacks,
          onSuccess: (response, stats, c, details) => {
            done(response.data instanceof ArrayBuffer ? response.data : null)
            strip(response.data)
            callbacks.onSuccess(response, stats, c, details)
          },
          onError: (error, c, details, stats) => {
            done(null)
            callbacks.onError(error, c, details, stats)
          },
          onTimeout: (stats, c, details) => {
            done(null)
            callbacks.onTimeout(stats, c, details)
          },
        })
      }
      go()
    }

    private release: (() => void) | null = null
    private aborted: (() => void) | null = null
    private wait(stop: () => void, aborted: () => void) {
      this.stop = stop
      this.aborted = aborted
    }

    abort() {
      const waiting = this.stop
      this.over = true
      this.stop = null
      if (waiting) {
        waiting()
        this.stats.aborted = true
        this.aborted?.()
        return
      }
      super.abort()
      this.release?.()
    }

    destroy() {
      this.over = true
      this.stop?.()
      this.stop = null
      super.destroy()
      this.release?.()
    }
  } as unknown as FragmentLoaderConstructor
}

/** The pane's own player's segments, kept as they come for the others. It
 *  loads just as it did: nothing it asks for waits, or comes from here. */
export function keepFrom(hls: Hls | null, pieces: FilmPieces) {
  if (!hls || hls.config.fLoader) return
  const Base = hls.config.loader
  hls.config.fLoader = class extends Base {
    private release: (() => void) | null = null
    load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
      const name = nameOf(context)
      const start = startOf(context)
      let mine = pieces.claim(name, start)
      const done = (data: ArrayBuffer | null) => {
        if (!mine) return
        mine = false
        pieces.done(name, start, data)
      }
      this.release = () => done(null)
      super.load(context, config, {
        ...callbacks,
        onSuccess: (response, stats, c, details) => {
          done(response.data instanceof ArrayBuffer ? response.data : null)
          callbacks.onSuccess(response, stats, c, details)
        },
        onError: (error, c, details, stats) => {
          done(null)
          callbacks.onError(error, c, details, stats)
        },
        onTimeout: (stats, c, details) => {
          done(null)
          callbacks.onTimeout(stats, c, details)
        },
      })
    }
    abort() {
      super.abort()
      this.release?.()
    }
    destroy() {
      super.destroy()
      this.release?.()
    }
  } as unknown as FragmentLoaderConstructor
}
