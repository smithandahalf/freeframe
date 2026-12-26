/**
 * Video elements kept, with their streams, from one visit to a tool to the
 * next (fork; why: lib/kept-stream). Each kind goes to the same use again, as
 * a stream keeps the tracks it was made with: a silent player's has no sound.
 *
 * Bounded: so many of each kind wait, and no more. One given back beyond that
 * is let go of for good.
 */
import { drop } from '@/lib/kept-stream'

export type Kind = 'pane' | 'spare' | 'silent'

/** Picture changes has two panes, one spare with sound and two without. */
const MOST: Record<Kind, number> = { pane: 2, spare: 1, silent: 2 }
const waiting: Record<Kind, HTMLVideoElement[]> = { pane: [], spare: [], silent: [] }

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
export const waitingNow = () => ({ pane: waiting.pane.length, spare: waiting.spare.length, silent: waiting.silent.length })

/** All of them let go of: signed out, or the page has no more use for them. */
export function emptyPool() {
  for (const k of Object.keys(waiting) as Kind[]) waiting[k].splice(0).forEach(drop)
}
