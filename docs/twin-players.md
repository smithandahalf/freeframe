# Picture Changes' two players (fork)

How the two pictures move, and what changed in the shared player files, for
anyone building on them (the persistent player, #405).

## The parts

| File | What it does |
| --- | --- |
| `apps/api/services/cut_diff.py` `_links` | Which stretch of each cut goes with which: `[new in, new out, old in, old out, what]`, record frames, outs exclusive. Sent as `links` beside `sync`, which is unchanged. |
| `apps/web/lib/twin-links.ts` | Looks a frame up in them, either way: the frame the other cut shows, whether it plays on or holds, and what to say. |
| `apps/web/lib/twin-transport.ts` | The transport: no React, takes two `<video>` elements through a small host object. |
| `apps/web/components/editorial/twin-player.tsx` | The interface; asks the transport for everything that moves a picture. |

## Rules

- **Ganged**, one cut leads and is never seeked or corrected while it plays. The heard one leads if both are on the same picture; otherwise the one last moved (its bar, its lane, a removed shot picked).
- The other follows the map. While its picture carries on, only the *silent* side's speed is trimmed. Where its picture carries on elsewhere, a still of its last matching frame stays up while it moves; it comes back moving, on the right frame.
- No correspondence is made up: a frame with none holds the last that matched, with "No matching picture". A replaced shot's own replacement plays beside it, labelled as such. A shot at another speed too.
- Both start when both are ready, and both wait if either has to load.
- Stopped, both are put on the exact middle of frames that go together, by the frame last drawn, not the clock.
- **Independent**, transport goes to the cut last selected.

## What changed in shared files

`twin-player.tsx`
- `gang`: an array means ganged (`NO_MAP`, empty, if there's no change map), `null` means independent. New optional `links`.
- `TwinHandle.scrub` takes a third argument, the lane dragged.
- `Pane`'s handle has `grab`, `cover` and `uncover` (the still) beside `video()`. `Pane` no longer seeks from its bar: `onBar('move', seconds)` / `onBar('end')`.
- Every frame number is `recordFrame` (`lib/gang.ts`): the clock's frame, floored. While a still is up, the timecode and map name the still's frame.
- `playing` comes from the transport. Nothing else may call `play()`, `pause()` or set `currentTime` or `playbackRate` on either element while the transport has them; `transport.release()` first (Old, then new does).

`use-tool-keys.ts`: optional `back` and `forward` take J and L from the shared shuttle.

`video-frames.ts`: the callback's type has `expectedDisplayTime`. No change in behaviour.

`use-video-player.ts` and `play-section.ts`: **not changed here.** They are in the separate playback PRs: #421 (a seek waits for its segment), #423 (`play-section`'s safety timer) and #419 (keeping the quality level).

## For the persistent player

- The transport takes elements at each refresh from `host.cut()`, so a video handed over while playing works if `cut()` returns it. Its place, `playbackRate` and paused state are then the transport's.
- #405 starts the earlier cut itself on a handover ("held until the next match"). `transport.setGang(true)`, or `play()` with the inherited cut selected, does that: it holds, waits for the next match and joins on the right frame. The two shouldn't both do it.

## Tests

`lib/__tests__/twin-transport.test.ts` (simulated players) and
`e2e/players/gang.spec.ts` (Chrome and WebKit), which reads the picture numbers
off both screens at every refresh.
