/**
 * Picture changes' secondary players, kept with their streams from one visit to
 * the next (fork; why: lib/kept-stream): the earlier cut's, and the further
 * ones of whichever cut follows. Not the later cut's, the one being worked on:
 * the workspace carries that from tool to tool itself (#405,
 * lib/workspace-transfer), film and all. These wait empty.
 *
 * Each kind goes to the same use again, as a stream keeps the tracks it was
 * made with: a silent player's has no sound.
 *
 * Bounded: so many of each kind wait, and no more. One given back beyond that
 * is let go of for good.
 */
import { drop } from '@/lib/kept-stream'

/** `carried`: for measurements on this branch only, the later cut's, standing
 *  in for the workspace's own carrying of it. */
export type Kind = 'earlier' | 'spare' | 'silent' | 'carried'

/** One of the earlier cut's own, one spare with sound and two without. */
const MOST: Record<Kind, number> = { earlier: 1, spare: 1, silent: 2, carried: 1 }
const waiting: Record<Kind, HTMLVideoElement[]> = { earlier: [], spare: [], silent: [], carried: [] }

/** One that waits, else a new one: as new, but for its stream. */
export function borrow(kind: Kind): HTMLVideoElement {
  const v = waiting[kind].pop() ?? document.createElement('video')
  v.className = ''
  v.style.zIndex = ''
  for (const k of Object.keys(v.dataset)) delete v.dataset[k]
  v.playsInline = true
  v.muted = false
  v.volume = 1
  v.defaultPlaybackRate = 1
  v.playbackRate = 1
  v.preservesPitch = true
  return v
}

/** Back in the pool, its stream parked (`kept`), or let go of. */
export function giveBack(kind: Kind, v: HTMLVideoElement, kept: boolean) {
  v.remove()
  if (!kept || waiting[kind].includes(v)) return
  if (waiting[kind].length >= MOST[kind]) drop(v)
  else waiting[kind].push(v)
}

/** How many wait, of each kind: for tests and the preview's lab. */
export const waitingNow = () => ({ earlier: waiting.earlier.length, spare: waiting.spare.length, silent: waiting.silent.length, carried: waiting.carried.length })

/** All of them let go of: signed out, or the page has no more use for them. */
export function emptyPool() {
  for (const k of Object.keys(waiting) as Kind[]) waiting[k].splice(0).forEach(drop)
}
