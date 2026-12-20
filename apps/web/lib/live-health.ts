/**
 * Room Health (fork): what this page tells the room about its connections
 * with each poll, and how it reads them.
 */
import type { LivePerson, PollExtras } from './live'

/** One page's numbers, as sent with each poll (the server sanitises them). */
export interface Health {
  /** The program level watched: 0 HD, 1 Data saver, 2 Cellular. */
  level?: number
  /** Everything this page receives, kbps (program and cameras). */
  down?: number
  /** What its camera sends, kbps. */
  up?: number
  /** Program loss over the last interval, %. */
  loss?: number
  /** Round trip to the server, ms. */
  rtt?: number
  /** On the home network (the media goes to a private address). */
  lan?: boolean
  /** Through Cloudflare's relay. */
  relay?: boolean
  cam_profile?: 'high' | 'standard' | 'economy'
  /** Other people's cameras turned off here (receives none). */
  cams_off?: boolean
  /** The program alone, kbps, and how long it has played steadily (s). */
  program_kbps?: number
  steady_s?: number
  /** The program's Auto saw trouble in its last sample (loss, a growing
   *  buffer, freezes): shared congestion is several of these at once. */
  strained?: boolean
  /** What this session is asking the room to step up. */
  wants?: 'program' | 'camera'
}

/** Why the room plans with the upload it does (services/live_upload). */
export interface UploadEstimate {
  why: 'start' | 'probing' | 'learned' | 'congested' | 'recovering' | 'manual'
  start_kbps: number
  max_kbps: number
  manual: boolean
}

/** The room's use of the home upload, from the server. */
export interface RoomUpload {
  upload_kbps: number
  budget_kbps: number
  remote: number
  reporting: number
  /** Held by an upgrade turn in progress. */
  reserved_kbps?: number
  estimate?: UploadEstimate
  /** Severe congestion (2): everything sheds a step at once, sound never.
   *  Otherwise the server asks one window at a time (PollExtras.shed). */
  squeeze?: 0 | 1 | 2
  /** Live rooms sharing the home upload right now. */
  rooms?: number
}

/** One plain line on why the room plans with this upload. */
export function explainEstimate(room: RoomUpload): string {
  const e = room.estimate
  const mbps = (k: number) => `${Math.round(k / 100) / 10} Mbps`
  if (!e) return `Planning with ${mbps(room.budget_kbps)} of upload.`
  const shared = (room.rooms ?? 1) > 1 ? ` Shared by ${room.rooms} live rooms.` : ''
  return explainWhy(e, room, mbps) + shared
}

function explainWhy(e: UploadEstimate, room: RoomUpload, mbps: (k: number) => string): string {
  switch (e.why) {
    case 'manual':
      return `Fixed by a host at ${mbps(room.budget_kbps)}.`
    case 'probing':
      return `Allowing up to ${mbps(room.budget_kbps)} for a moment: kept only if the extra is carried smoothly.`
    case 'learned':
      return `Learned from smooth viewing: ${mbps(room.budget_kbps)} (up to ${mbps(e.max_kbps)}).`
    case 'congested':
      return `Lowered to ${mbps(room.budget_kbps)}: several people outside the home had trouble at once.`
    case 'recovering':
      return `Coming back up toward ${mbps(e.start_kbps)} now things are smooth.`
    default:
      return `Starting at ${mbps(room.budget_kbps)}; it rises (up to ${mbps(e.max_kbps)}) only while viewing stays smooth.`
  }
}

const isPrivate = (ip: string) =>
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|fe80:|fc|fd|::1$)/i.test(ip)

/**
 * Where a connection's media goes, from its selected candidate pair: to a
 * private address (the home network), through a relay, or neither (the
 * internet); null for each when the browser doesn't say.
 */
export function routeOf(report: RTCStatsReport): { lan: boolean | null; relay: boolean | null; rtt: number | null } {
  const byId = new Map<string, Record<string, unknown>>()
  let pair: Record<string, unknown> | null = null
  let transportPair: string | null = null
  report.forEach((s) => {
    const r = s as Record<string, unknown>
    byId.set(String(r.id), r)
    if (r.type === 'transport' && typeof r.selectedCandidatePairId === 'string') transportPair = r.selectedCandidatePairId
    if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' && !pair) pair = r
  })
  if (transportPair && byId.get(transportPair)) pair = byId.get(transportPair)!
  if (!pair) return { lan: null, relay: null, rtt: null }
  const p = pair as Record<string, unknown>
  const local = byId.get(String(p.localCandidateId))
  const remote = byId.get(String(p.remoteCandidateId))
  const relay =
    local || remote ? local?.candidateType === 'relay' || remote?.candidateType === 'relay' : null
  const addr = (remote?.address ?? remote?.ip) as string | undefined
  const lan = relay ? false : addr ? isPrivate(addr) : null
  const rtt = typeof p.currentRoundTripTime === 'number' ? Math.round(p.currentRoundTripTime * 1000) : null
  return { lan, relay, rtt }
}

/** kbps from a cumulative byte counter's change. */
export function kbps(bytes: number, prevBytes: number | undefined, seconds: number): number | null {
  if (prevBytes === undefined || seconds <= 0 || bytes < prevBytes) return null
  return Math.round(((bytes - prevBytes) * 8) / seconds / 1000)
}

export const LEVEL_NAME = ['HD', 'Data saver', 'Cellular']

/** What the program levels cost each viewer, kbps (picture and sound),
 *  for asking the room before stepping up. HD is OBS's own bitrate. */
export const PROGRAM_KBPS = [6000, 1600, 700]

/** Extra upload a step up from `level` would add for one viewer. */
export function extraForUp(level: number): number {
  if (level <= 0) return 0
  return Math.max(0, PROGRAM_KBPS[level - 1] - PROGRAM_KBPS[level])
}

/** How a person is doing, in a few words, for the list. */
export function describePerson(p: LivePerson & { health?: Health }): string {
  const h = p.health
  if (!h) return 'no numbers yet'
  const parts: string[] = []
  if (h.level !== undefined) parts.push(LEVEL_NAME[h.level] ?? '?')
  if (h.down !== undefined) parts.push(`${(h.down / 1000).toFixed(1)} Mbps in`)
  if (h.loss !== undefined && h.loss >= 0.5) parts.push(`${h.loss.toFixed(1)}% lost`)
  parts.push(h.relay ? 'via relay' : h.lan ? 'home network' : h.lan === false ? 'internet' : 'network unknown')
  return parts.join(' · ')
}

/**
 * Whether the server takes part in upgrades (fork): 'yes' once a poll has
 * answered with the room's upload; 'legacy' once a poll has answered without
 * it (an older server, which leaves stepping up to Auto alone); 'unknown'
 * until a poll has answered at all. A poll that is late or fails tells
 * nothing, so it stays as it was: no answer is never taken for an older
 * server. Once a server has answered with the room it stays 'yes'.
 */
export type RoomChecks = 'unknown' | 'yes' | 'legacy'

export function roomChecks(prev: RoomChecks, poll: PollExtras | null | undefined): RoomChecks {
  if (prev === 'yes' || !poll) return prev
  return poll.room ? 'yes' : 'legacy'
}

/** May Auto step up? Only with the room's go-ahead, or on a server known to
 *  be older; never while it's not yet known (the starting quality holds). */
export function roomAllowsUp(checks: RoomChecks, granted: boolean): boolean {
  return checks === 'legacy' || (checks === 'yes' && granted)
}
