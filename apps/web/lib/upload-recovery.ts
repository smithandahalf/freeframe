/**
 * Getting stopped uploads moving again (fork): after the Mac wakes, the
 * network comes back, or the window comes back to the front.
 *
 * Two parts, both plain data and promises:
 *
 * - `wakeBackoffs()`: a part waiting out its retry backoff (up to two minutes
 *   on the last rung) tries again now instead. It doesn't add an attempt or
 *   restart anything: a part mid-transfer is untouched; only sleepers wake.
 * - `createRecoveryCoordinator(run)`: events arrive together (a wake brings
 *   the network back, which brings the window to the front, which is a focus
 *   and a visibility change). They are folded into one run after they settle,
 *   one run at a time; events during a run make exactly one more run after
 *   it. The run itself decides what to do, per upload, and must be
 *   idempotent (the store's resume refuses a row already queued or running).
 */

export type RecoveryReason = 'wake' | 'online' | 'visible' | 'focus' | 'pageshow' | 'timer'

const wakers = new Set<() => void>()

/** Called by a backoff sleep: `fn` ends the sleep early. Returns the unsubscribe. */
export function onBackoffWake(fn: () => void): () => void {
  wakers.add(fn)
  return () => {
    wakers.delete(fn)
  }
}

/** Every part asleep in its backoff tries again now. Returns how many woke. */
export function wakeBackoffs(): number {
  const all = [...wakers]
  wakers.clear()
  for (const w of all) w()
  return all.length
}

export interface RecoveryCoordinator {
  /** Ask for a run, for this reason. */
  request(reason: RecoveryReason): void
  /** A run is going on now. */
  readonly running: boolean
  /** Stop any pending run (tests, teardown). */
  cancel(): void
}

/**
 * One recovery at a time, after events settle (`settleMs`): reasons seen
 * before the run starts are handed to it together; reasons that come while
 * it runs make one more run when it ends, with those reasons.
 */
export function createRecoveryCoordinator(
  run: (reasons: ReadonlySet<RecoveryReason>) => void | Promise<void>,
  settleMs = 750,
): RecoveryCoordinator {
  let pending = new Set<RecoveryReason>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false

  const start = async () => {
    timer = null
    if (running) return
    const reasons = pending
    pending = new Set()
    running = true
    try {
      await run(reasons)
    } catch (err) {
      // A recovery that failed is not an upload error: the next event tries again.
      console.error('Upload recovery failed', err)
    } finally {
      running = false
      if (pending.size > 0 && timer === null) timer = setTimeout(() => void start(), settleMs)
    }
  }

  return {
    request(reason) {
      pending.add(reason)
      if (running || timer !== null) return
      timer = setTimeout(() => void start(), settleMs)
    },
    get running() {
      return running
    },
    cancel() {
      if (timer !== null) clearTimeout(timer)
      timer = null
      pending = new Set()
    },
  }
}

/**
 * How long to wait before trying an automatic resume again after `failures`
 * tries that didn't hold: 15 s, 30 s, 1 min, 2 min, then every 5 min. An
 * upload left alone keeps being tried, gently, for as long as the page is
 * open; a wake or the network coming back tries at once.
 */
export function autoResumeDelayMs(failures: number): number {
  const steps = [15_000, 30_000, 60_000, 120_000]
  return failures < steps.length ? steps[Math.max(0, failures)] : 300_000
}
