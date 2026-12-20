/**
 * Renewing a guest's Live Room credentials (fork).
 *
 * Renewal is asked for before the credentials run out (scheduled), when a
 * connection is refused, and again on waking or coming back online if an
 * earlier try is still owed. A refusal of the renewal itself (403: the
 * links were turned off) ends the visit at once, as before. Anything else
 * that goes wrong (no network, a timeout, a server error) is tried again
 * with a growing, capped, randomised wait, until it works or the page goes.
 */
import { retryDelay } from './live'

export type RenewResult = { status: number; fresh?: unknown }

export interface RenewDeps {
  /** Asks the server; throws on a network error or timeout. */
  request(token: string): Promise<RenewResult>
  /** The token to renew (null: not in the room). */
  token(): string | null
  /** New credentials arrived. */
  apply(fresh: unknown): void
  /** The links were turned off. */
  revoked(): void
  schedule(fn: () => void, ms: number): () => void
  now(): number
  random?: () => number
}

export interface RenewOptions {
  /** First retry wait and the most it grows to, ms. */
  first: number
  cap: number
  /** A refused connection asks again at most this often (ms). */
  minGap: number
}

export const GUEST_RENEW: RenewOptions = { first: 5_000, cap: 60_000, minGap: 30_000 }

export class Renewer {
  private busy = false
  private attempt = 0
  private retry: (() => void) | null = null
  private lastAsked = -Infinity
  private stopped = false

  constructor(
    private deps: RenewDeps,
    private opts: RenewOptions = GUEST_RENEW,
  ) {}

  /** Renew now. `why` refused: at most once per minGap, unless a retry is
   *  owed anyway. */
  renew(why: 'scheduled' | 'refused' | 'wake' = 'scheduled') {
    if (this.stopped || this.busy) return
    if (why === 'refused' && !this.retry && this.deps.now() - this.lastAsked < this.opts.minGap) return
    if (why === 'wake' && !this.retry) return
    this.cancelRetry()
    void this.run()
  }

  /** Pending: a retry is owed. */
  get owed() {
    return this.retry !== null
  }

  stop() {
    this.stopped = true
    this.cancelRetry()
  }

  private cancelRetry() {
    this.retry?.()
    this.retry = null
  }

  private async run() {
    const token = this.deps.token()
    if (!token) return
    this.busy = true
    this.lastAsked = this.deps.now()
    let result: RenewResult | null = null
    try {
      result = await this.deps.request(token)
    } catch {
      result = null
    } finally {
      this.busy = false
    }
    if (this.stopped) return
    if (result && result.status === 403) {
      this.deps.revoked()
      return
    }
    if (result && result.status >= 200 && result.status < 300 && result.fresh) {
      this.attempt = 0
      this.deps.apply(result.fresh)
      return
    }
    // No network, a timeout, a server error: again, later.
    const wait = retryDelay(this.attempt++, { first: this.opts.first, cap: this.opts.cap, random: this.deps.random })
    this.retry = this.deps.schedule(() => {
      this.retry = null
      void this.run()
    }, wait)
  }
}
