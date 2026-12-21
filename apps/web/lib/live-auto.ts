/**
 * Live Room Auto (fork): stepping a quality down when the connection can't
 * keep up, and back up when it has been calm for a while.
 *
 * Down is quick (four strained seconds' worth). Up is slow and careful:
 *
 *  - only after a long calm spell of *observed* healthy playback: the
 *    spell is counted in samples actually taken, and starts over after a
 *    gap in sampling (a sleeping laptop, a hidden tab, an outage), a
 *    reconnect, or waking (autoInterrupted);
 *  - the spell's length is drawn at random per viewer each time, so a room
 *    that stepped down together doesn't step back up together;
 *  - never above where Auto started (the ceiling);
 *  - a new feed has a deadline to become ready; an upgrade that misses it
 *    is abandoned (the working feed stays) and the next try waits longer;
 *  - probation starts when the new feed is actually showing, and samples
 *    while it's still connecting (the old feed's) count for nothing;
 *  - trouble on probation undoes the step, and the next try at that level
 *    waits twice as long (up to a cap).
 *
 * Levels count down the ladder: 0 is the best, higher is lighter.
 */

export interface AutoConfig {
  /** Strained seconds' worth that steps down. */
  downAfter: number
  /** Calm needed before stepping up, ms: base plus a random part. */
  upBaseMs: number
  upJitterMs: number
  /** After a change takes effect, strain is ignored this long. */
  settleMs: number
  /** Trouble this soon after a step up takes effect undoes it. */
  probationMs: number
  /** Longest wait before trying a level that failed again. */
  maxBackoffMs: number
  /** A gap between samples longer than this isn't calm time. */
  gapMs: number
  /** How long a new feed may take to become ready (0: changes take
   *  effect at once, as a webcam's limits do). */
  pendingMs: number
}

/** The home upload is shared by everyone: careful going up (60–90 s). */
export const PROGRAM_AUTO: AutoConfig = {
  downAfter: 4,
  upBaseMs: 60_000,
  upJitterMs: 30_000,
  settleMs: 8_000,
  probationMs: 30_000,
  maxBackoffMs: 10 * 60_000,
  gapMs: 3_000,
  pendingMs: 25_000,
}

/** My webcam's Auto: Standard down to Economy and back, never above
 *  Standard on its own (High is the person's choice). */
export const CAMERA_AUTO: AutoConfig = {
  downAfter: 4,
  upBaseMs: 60_000,
  upJitterMs: 30_000,
  settleMs: 5_000,
  probationMs: 30_000,
  maxBackoffMs: 10 * 60_000,
  gapMs: 3_000,
  pendingMs: 0,
}

export interface AutoState {
  level: number
  /** The best level Auto may go back up to. */
  ceiling: number
  /** The lightest level. */
  floor: number
  strain: number
  /** When the current calm spell started (null: none under way). */
  calmSince: number | null
  /** Healthy samples seen in this calm spell. */
  calmSamples: number
  /** How long this calm spell must last before stepping up. */
  upAfterMs: number
  /** When the level last took effect. */
  changedAt: number
  /** When the last sample came (null: none yet). */
  lastSampleAt: number | null
  /** A new level asked for whose feed isn't showing yet. */
  pending: { from: number; to: number; up: boolean; since: number } | null
  /** The level we stepped up from, while on probation. */
  probation: { from: number; until: number } | null
  /** Per level: how long to wait before trying it again after it failed. */
  backoff: Record<number, number>
  /**
   * Joining (fork): started below the ceiling to ask the room first. Steps
   * up as soon as the feed is settled and the room says yes, with no calm
   * spell; strain on the way ends it (Auto as usual from then on).
   */
  admitting: boolean
}

export interface AutoSample {
  /** Strained this second (the caller's rule: loss, buffer growing,
   *  freezes, the encoder held back…). */
  strained: boolean
  /** False when the connection hasn't shown room for the next level up:
   *  no step up yet. */
  roomForUp?: boolean
}

export function startAuto(
  level: number,
  floor: number,
  now: number,
  cfg: AutoConfig,
  random = Math.random,
  /** Join below this and ask the room to come up to it (admission). */
  admitTo?: number,
): AutoState {
  const ceiling = admitTo !== undefined && admitTo < level ? admitTo : level
  return {
    level,
    ceiling,
    admitting: ceiling < level,
    floor,
    strain: 0,
    calmSince: null,
    calmSamples: 0,
    upAfterMs: cfg.upBaseMs + random() * cfg.upJitterMs,
    changedAt: now,
    lastSampleAt: null,
    pending: null,
    probation: null,
    backoff: {},
  }
}

const neededSamples = (ms: number) => Math.floor((ms / 1000) * 0.9)

function failUp(s: AutoState, failed: number, from: number, now: number, cfg: AutoConfig, random: () => number): AutoState {
  const wait = Math.min(cfg.maxBackoffMs, Math.max(cfg.upBaseMs, (s.backoff[failed] ?? cfg.upBaseMs) * 2))
  return {
    ...s,
    level: from,
    strain: 0,
    calmSince: null,
    calmSamples: 0,
    upAfterMs: wait + random() * cfg.upJitterMs,
    changedAt: now,
    pending: null,
    probation: null,
    backoff: { ...s.backoff, [failed]: wait },
  }
}

function move(s: AutoState, to: number, up: boolean, now: number, cfg: AutoConfig, random: () => number): AutoState {
  const next: AutoState = {
    ...s,
    level: to,
    strain: 0,
    calmSince: null,
    calmSamples: 0,
    upAfterMs: Math.max(cfg.upBaseMs, s.backoff[up ? to : s.level] ?? 0) + random() * cfg.upJitterMs,
    probation: null,
    pending: null,
  }
  if (cfg.pendingMs > 0) return { ...next, pending: { from: s.level, to, up, since: now } }
  // Takes effect at once.
  return { ...next, changedAt: now, probation: up ? { from: s.level, until: now + cfg.probationMs } : null }
}

/**
 * A new feed's deadline, on its own clock (the caller runs this from a
 * timer too, so it holds even when the old feed has stopped reporting).
 * Past it, an upgrade is abandoned (back to the working feed, longer wait
 * next time); a lighter feed slow to come stays asked for, and Auto judges
 * again. Before it, nothing changes.
 */
export function autoExpire(s: AutoState, now: number, cfg: AutoConfig, random = Math.random): AutoState {
  if (!s.pending || now - s.pending.since < cfg.pendingMs) return s
  if (s.pending.up) return failUp(s, s.pending.to, s.pending.from, now, cfg, random)
  return { ...s, pending: null, changedAt: now }
}

/** One second of Auto. Returns the next state. */
export function autoStep(s: AutoState, sample: AutoSample, now: number, cfg: AutoConfig, random = Math.random): AutoState {
  // A new feed still connecting: the samples are the old feed's, and count
  // for nothing. Past the deadline (autoExpire), an upgrade is abandoned.
  if (s.pending) {
    const expired = autoExpire(s, now, cfg, random)
    return expired === s ? { ...s, lastSampleAt: now } : { ...expired, lastSampleAt: now }
  }
  // A gap in sampling isn't calm time.
  let base = s
  if (s.lastSampleAt !== null && now - s.lastSampleAt > cfg.gapMs) base = { ...s, calmSince: null, calmSamples: 0 }
  base = { ...base, lastSampleAt: now }
  if (now - base.changedAt < cfg.settleMs) return base
  const probation = base.probation && now < base.probation.until ? base.probation : null

  if (sample.strained) {
    // Trouble on probation: straight back down, and wait longer next time.
    if (probation) return failUp(base, base.level, probation.from, now, cfg, random)
    // Trouble while joining: no quick admission; Auto as usual.
    if (base.admitting) base = { ...base, admitting: false }
    const strain = base.strain + 1
    if (strain >= cfg.downAfter && base.level < base.floor) return move(base, base.level + 1, false, now, cfg, random)
    return { ...base, strain, calmSince: null, calmSamples: 0 }
  }

  const strain = Math.max(0, base.strain - 1)
  const calmSince = base.calmSince ?? now
  const calmSamples = base.calmSamples + 1
  // Joining: up as soon as the room says yes (the feed is settled).
  if (base.admitting && base.level > base.ceiling && sample.roomForUp === true) {
    const next = move(base, base.level - 1, true, now, cfg, random)
    return { ...next, admitting: next.level > next.ceiling }
  }
  if (
    base.level > base.ceiling &&
    sample.roomForUp !== false &&
    now - calmSince >= base.upAfterMs &&
    calmSamples >= neededSamples(base.upAfterMs)
  ) {
    return move(base, base.level - 1, true, now, cfg, random)
  }
  return { ...base, strain, calmSince, calmSamples, probation }
}

/** Calm long enough that Auto would step up if the room had room: the
 *  moment to ask (Room Health's upgrade turns). */
export function autoWantsUp(s: AutoState, now: number, cfg?: AutoConfig): boolean {
  if (s.admitting && !s.pending && s.level > s.ceiling) return !cfg || now - s.changedAt >= cfg.settleMs
  return (
    !s.pending &&
    s.level > s.ceiling &&
    s.calmSince !== null &&
    now - s.calmSince >= s.upAfterMs &&
    s.calmSamples + 1 >= neededSamples(s.upAfterMs)
  )
}

/** The feed for `level` is showing now: the change takes effect, and a
 *  step up's probation starts. */
export function autoActivated(s: AutoState, level: number, now: number, cfg: AutoConfig): AutoState {
  if (!s.pending || s.pending.to !== level) return s
  return {
    ...s,
    pending: null,
    changedAt: now,
    calmSince: null,
    calmSamples: 0,
    strain: 0,
    probation: s.pending.up ? { from: s.pending.from, until: now + cfg.probationMs } : null,
  }
}

/** A reconnect, waking, or coming back online: the calm spell starts over
 *  (nothing was observed meanwhile). */
export function autoInterrupted(s: AutoState): AutoState {
  if (s.calmSince === null && s.calmSamples === 0 && s.strain === 0) return s
  return { ...s, calmSince: null, calmSamples: 0, strain: 0 }
}

/**
 * The room asks this session to shed one step (Room Health: the home
 * upload is over its ceiling, and this feed was picked): one level down at
 * once, unless already at the floor or mid-switch. Auto comes back up later
 * in the usual way, with the room's go-ahead.
 */
export function autoShed(s: AutoState, now: number, cfg: AutoConfig, random = Math.random): AutoState {
  if (s.pending || s.level >= s.floor) return s
  return { ...move(s, s.level + 1, false, now, cfg, random), admitting: false }
}
