# Proposal: one player that stays while you change workspaces

Status: **implementation plan, for review**. No code yet. Separate from the playback
fixes (#389, #391, #393) and from the playlist work (#392).

## The problem

Review, Cut list, Opticals, Transcript, ADR and Continuity all show the same
film, and each makes its own player. Changing workspace destroys one player
and builds another: the stream is asked for again, its playlist is fetched and
parsed, the media is buffered again from nothing, and the picture returns to
the remembered frame with a seek.

Measured:

| | Current engine (Safari's own HLS) | Previous engine (hls.js) |
|---|---|---|
| Feature-length film, Mac Studio, switching workspace | 2.8 to 4.6 s | 2.6 to 5.0 s |
| Short test clip in CI (WebKit), opened again | 125 to 214 ms, 12 requests | 59 to 96 ms, 5 requests |
| Short test clip in CI (WebKit), **same player moved** | 41 to 65 ms, **0 requests** | 33 to 66 ms, **0 requests** |

In the CI test the moved player kept its exact frame, its picture and its
buffer. It was **paused** each time; moving one that is playing isn't tested.

**Do #392 first, then measure again.** Most of the Studio's wait is the server
signing the playlist, which #392 cuts. If switching is then well under a
second, this proposal is about continuity (no blank, no re-buffering, playing
on through the switch) more than speed, and may not be worth its risk.

## The idea

The film's page already has a layout that stays mounted while the workspaces
under it change (`assets/[assetId]/layout.tsx`). It would own the player:

- **Host**, in that layout: one `<video>`, and the one `useVideoPlayer` that
  drives it. It is keyed by film and version.
- **Slot**, in each workspace: an empty box where the picture goes. When a
  workspace opens, the host moves its `<video>` into that box. When it closes,
  the `<video>` goes back to a hidden holder in the layout.
- **Everything else stays where it is.** Bars, marks, ranges, buttons,
  annotations and shortcuts belong to the workspace, as now. The interface
  doesn't change.

The `<video>` is made by the host, not by a workspace's React tree, so React
never tries to remove an element that has moved. It is always somewhere in the
document (a slot or the holder): an element taken out of the document is
paused by the browser.

## Which workspaces share it

| Workspace | Player now | Shares it? |
|---|---|---|
| Review | main player | Yes |
| Cut list, Opticals | mark player | Yes, when the picture is this film and version. They can show a linked picture instead; then they open their own, as now |
| Transcript, ADR, Continuity | mark player | Yes, on the same version |
| VFX, Music | none (quick look only) | It waits in the holder, paused, and keeps its place |
| Conform, script map | none | Same |
| Changes, Compare | two players | No, at first. Two films in step have their own rules |
| Quick Look | its own | No. It must not move the main player (#393) |
| Share and tracker links, Live Room | their own | No. Different access and lifetime |

**The same film and version is the rule**, checked by id. Anything else opens
its own player exactly as today, so a wrong match can't show the wrong picture.

## What has to be got right

1. **Who is in charge.** Review writes the time to the shared review store
   (comments, annotations); the tools don't (`detached`). That is fixed when a
   player opens today. It would have to follow the slot, and change in the same
   step as the move, or a tool could move a comment's time.
2. **Leaving while playing.** Today a switch stops playback and returns paused.
   This keeps that: the host pauses on leaving, with the same pause as the
   button, so the frame seen is the frame kept. Playing on through a switch is
   possible later, as a choice of its own.
3. **An explicit place wins.** A link to a comment, shot or line must still go
   there. The remembered place is not restored, because nothing was lost.
4. **Per-workspace settings.** Speed, volume, mute, quality, loop and In/Out:
   speed, volume and quality carry over; loops, shuttle and In/Out belong to
   the workspace and are cleared on leaving, as now.
5. **Audio meters.** A browser lets an element be connected to Web Audio only
   once, for its life. The connection must move to the host, or meters fail
   (or the sound goes) on the second visit.
6. **The picture's rate.** One rate for the film and version, from #384's
   shared resolution, instead of each workspace passing its own. Transcript
   passes a fixed 24 today.
7. **Fullscreen.** Leave it before moving. Moving a fullscreen element ends it
   unpredictably.
8. **Access and expiry.** The stream address lasts 24 hours. A player kept for
   that long needs a new one, at a pause, keeping the frame. Losing access
   still ends playback on the next request, as now.
9. **Memory.** One buffer instead of one after another, but kept while on VFX
   or Music. It is released on leaving the film or changing version.
10. **Both engines.** The host doesn't care which engine plays; both must pass.

## Implementation plan

### What gets built

| Part | What it does |
|---|---|
| `components/player/film-player-host.tsx` | Mounted by the film page's layout, outside the part that swaps with the workspace. Makes one `<video>`, runs `useVideoPlayer` and `usePlayheadMemory` on it, and keeps a hidden holder for it. Keyed by film and version. |
| `components/player/film-player-slot.tsx` | The box in a workspace. As the workspace mounts it puts the host's `<video>` in the box, before the page is painted; as it unmounts it gives it back to the holder, in the same step, so the element is never out of the document. |
| `hooks/use-film-player.ts` | What a workspace's player asks: "is there a shared player for this film and version?" Gives back the same controls `useVideoPlayer` does, or null. |

**The workspaces themselves don't change.** `MarkPlayer` asks for the shared
player; with one, it draws a slot instead of its own `<video>` and uses the
shared controls. With none (a linked picture, another version, a share link)
it does exactly what it does today. Cut List, Opticals, Transcript, ADR and
Continuity all go through `MarkPlayer` and its handle (`seek`, `toggle`,
`step`, `video()`), so none of them needs editing. Review's `VideoPlayer` gets
the same treatment, last.

### What has to change first in `useVideoPlayer`

- `detached` (whether it writes to Review's shared time) is part of the effect
  that opens the stream, so changing it today would reload the film. It becomes
  something read when needed, set by the slot that has the player.
- The same for the start position and the picture's rate, which already are.
- Listeners a workspace adds to the element are removed when it leaves. They
  are today; a test will hold it.

### Pull requests

Each stands on its own and can be reverted on its own. The setting is off until
the last.

1. **`useVideoPlayer` can change hands without reloading.** No visible change.
2. **Host, slot, and `MarkPlayer` using them**, behind a setting. This covers
   Cut List, Opticals, Transcript, ADR and Continuity at once. VFX and Music
   keep the player waiting in the holder, paused.
3. **Review joins.** Comments, annotations, the review store, audio meters,
   fullscreen and the live "watch together" are checked here.
4. **On by default**, after the Studio check. The setting stays for a release.

### It goes on only if

- switching shows the same frame, with no black and no request for media, in
  every pair of workspaces;
- opening a film is no slower than before;
- sound, meters, volume and quality carry on unchanged;
- closing a film lets go of its stream and memory;
- turning the setting off gives exactly today's behaviour.

### Which engine

Either works: the host doesn't care. The plan assumes hls.js for the film's
player, with Safari's own player kept for Quick Look, which is how the
"previous" engine already divides them. hls.js also keeps the audio meters
working: they can't read the stream when Safari's own player is opened the
fast way #389 added.

## How it would be tested

- In WebKit and Chromium, both engines, at 23.976, 24, 25 and 59.94: for every
  pair of workspaces, the frame on screen before and after is the same, read
  from the picture; no media requests; a step straight after lands on the next
  frame.
- Switching while playing, while seeking, while buffering, and quickly back
  and forth.
- A comment written straight after coming back to Review has the frame on
  screen.
- A linked picture, another version, and a link to a place each open correctly.
- Meters and sound after five switches.
- On the Studio: the same with a feature-length film, for at least 20 switches
  per engine, with memory before and after.

## Alternatives

- **Do nothing more than #392 and #393.** No risk. Switching still shows a
  blank and buffers again, but may be fast enough.
- **Keep every workspace mounted and hide the others.** Simple, but several
  players of the same film hold decoders and buffers at once, and hidden
  workspaces go on working.
- **Keep the last frame as a still while the new player opens.** Hides the
  blank without changing players. The still can't be stepped or annotated, and
  it could be mistaken for the live picture, so it isn't recommended here.

## Recommendation

Go on with it after #392 is in use and timed. Pull request 1 is safe to prepare
now. Judge 2 on the Studio, with a feature-length film, before starting 3.
