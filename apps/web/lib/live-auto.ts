/**
 * Live Room Auto (fork): stepping a quality down when the connection can't
 * keep up, and back up when it has been calm for a while.
 *
 * Down is quick (four strained seconds' worth). Up is slow and careful:
 *
 *  - only after a long calm spell, whose length is drawn at random per
 *    viewer each time (so a room that all stepped down together doesn't
 *    all step back up in the same second and knock itself down again);
 *  - never above where Auto started (the ceiling: what suits this
 *    connection, or a guest's Data saver), so Auto only ever recovers;
 *  - a step up that brings trouble within the probation window is undone,
 *    and the next try at that level waits twice as long (up to a cap).
 *
 * After any change, strain is ignored briefly while the new feed settles.
 * Levels count down the ladder: 0 is the best, higher is lighter.
 */

export interface AutoConfig {
  /** Strained seconds' worth that steps down. */
  downAfter: number
  /** Calm needed before stepping up, ms: base plus a random part. */
  upBaseMs: number
  upJitterMs: number
  /** After a change, strain is ignored this long (the switch settling). */
  settleMs: number
  /** Trouble this soon after stepping up undoes it. */
  probationMs: number
  /** Longest wait before trying a level that failed again. */
  maxBackoffMs: number
}

export const PROGRAM_AUTO: AutoConfig = {
  downAfter: 4,
  upBaseMs: 45_000,
  upJitterMs: 30_000,
  settleMs: 8_000,
  probationMs: 30_000,
  maxBackoffMs: 10 * 60_000,
}

export interface AutoState {
  level: number
  /** The best level Auto may go back up to. */
  ceiling: number
  /** The lightest level. */
  floor: number
  strain: number
  /** When the current calm spell started (null: strained now). */
  calmSince: number | null
  /** How long this calm spell must last before stepping up. */
  upAfterMs: number
  /** When the level last changed. */
  changedAt: number
  /** The level we stepped up from, while on probation. */
  probation: { from: number; until: number } | null
  /** Per level: how long to wait before trying it again after it failed. */
  backoff: Record<number, number>
}

export interface AutoSample {
  /** Strained this second (the caller's rule: loss, buffer growing,
   *  freezes, the encoder held back…). */
  strained: boolean
  /** False when the connection plainly hasn't room for the next level up
   *  (the browser's bandwidth estimate is below it): no step up yet. */
  roomForUp?: boolean
}

export function startAuto(level: number, floor: number, now: number, cfg: AutoConfig, random = Math.random): AutoState {
  return {
    level,
    ceiling: level,
    floor,
    strain: 0,
    calmSince: now,
    upAfterMs: cfg.upBaseMs + random() * cfg.upJitterMs,
    changedAt: now,
    probation: null,
    backoff: {},
  }
}

/** One second of Auto. Returns the next state (the same object if nothing
 *  changed). */
export function autoStep(s: AutoState, sample: AutoSample, now: number, cfg: AutoConfig, random = Math.random): AutoState {
  const settling = now - s.changedAt < cfg.settleMs
  if (settling) return s
  const probation = s.probation && now < s.probation.until ? s.probation : null

  if (sample.strained) {
    // Trouble on probation: straight back down, and wait longer next time.
    if (probation) {
      const failed = s.level
      const wait = Math.min(cfg.maxBackoffMs, Math.max(cfg.upBaseMs, (s.backoff[failed] ?? cfg.upBaseMs) * 2))
      return {
        ...s,
        level: probation.from,
        strain: 0,
        calmSince: null,
        upAfterMs: wait + random() * cfg.upJitterMs,
        changedAt: now,
        probation: null,
        backoff: { ...s.backoff, [failed]: wait },
      }
    }
    const strain = s.strain + 1
    if (strain >= cfg.downAfter && s.level < s.floor) {
      return {
        ...s,
        level: s.level + 1,
        strain: 0,
        calmSince: null,
        upAfterMs: Math.max(cfg.upBaseMs, s.backoff[s.level] ?? 0) + random() * cfg.upJitterMs,
        changedAt: now,
        probation: null,
      }
    }
    return { ...s, strain, calmSince: null }
  }

  const strain = Math.max(0, s.strain - 1)
  const calmSince = s.calmSince ?? now
  if (s.level > s.ceiling && sample.roomForUp !== false && now - calmSince >= s.upAfterMs) {
    const to = s.level - 1
    return {
      ...s,
      level: to,
      strain: 0,
      calmSince: now,
      upAfterMs: Math.max(cfg.upBaseMs, s.backoff[to] ?? 0) + random() * cfg.upJitterMs,
      changedAt: now,
      probation: { from: s.level, until: now + cfg.probationMs },
    }
  }
  if (strain === s.strain && calmSince === s.calmSince && probation === s.probation) return s
  return { ...s, strain, calmSince, probation }
}

/** For my webcam's Auto: Standard down to Economy and back, never above
 *  Standard on its own (High is the person's choice). */
export const CAMERA_AUTO: AutoConfig = {
  downAfter: 4,
  upBaseMs: 60_000,
  upJitterMs: 30_000,
  settleMs: 5_000,
  probationMs: 30_000,
  maxBackoffMs: 10 * 60_000,
}
