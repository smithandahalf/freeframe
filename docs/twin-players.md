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
- Both start when both are ready, and both wait if either has to load, for as long as it takes. Neither ever starts because the other is late. After 0.4 s the one waited for says "Loading…" (`shows: 'loading'`); every 8 s it's asked for again; after three more goes both stop and it says "Not loaded. Play to try again" (`'failed'`), and Play starts afresh.
- Speed is only used in Chrome. Safari's engine stands still for some 200 ms at each change of speed, and starts a player only on the beat of the sound output (4096 samples, 85.3 ms at 48 kHz): measured on the Mac Studio, two players are whole beats apart at every start, and then don't drift. For some 300 ms after `play()` its clock also reads one beat further on than it is, steadily, and then falls back: a place read in that time is wrong. So there the second is put on the frame that is right for the beat it will start on. Where the leader is in the beat (`onBeat`) belongs to that leader since it last started: after an adoption, a change of leader or a change of speed it's measured afresh by the first go, so a join there can take two goes (about a second) where a changed cut takes one.
- Stopped, both are put on the exact middle of frames that go together, by the frame last drawn, not the clock (read three refreshes after the stop, as one may still be on its way).
- **Independent**, transport goes to the cut last selected. Dragged both at once (the middle of the map), each cut goes back to what it was doing itself, at its own speed, and the selection stays.

## What changed in shared files

`twin-player.tsx`
- `gang`: an array means ganged (`NO_MAP`, empty, if there's no change map), `null` means independent. New optional `links`.
- `TwinHandle.scrub` takes a third argument, the lane dragged.
- `Pane`'s handle has `grab`, `cover` and `uncover` (the still) beside `video()`. `Pane` no longer seeks from its bar: `onBar('move', seconds)` / `onBar('end')`.
- Every frame number is `recordFrame` (`lib/gang.ts`): the clock's frame, floored. While a still is up, the timecode and map name the still's frame.
- `playing` comes from the transport. Nothing else may call `play()`, `pause()` or set `currentTime` or `playbackRate` on either element while the transport has them; `transport.release()` first (Old, then new does).

`use-tool-keys.ts`: optional `back` and `forward` take J and L from the shared shuttle.

`use-video-player.ts` and `play-section.ts`: **not changed here.** They are in the separate playback PRs: #421 (a seek waits for its segment), #423 (`play-section`'s safety timer) and #419 (keeping the quality level).

## For the persistent player

`transport.adopt(which)` takes over a picture that is already playing.

- Call it once the inherited `<video>` is what `host.cut(which)` returns, after `setLinks`. Ganged is the state a transport starts in, so `setGang(true)` does nothing at that point; `adopt` works in either mode.
- Nothing is done to the inherited element: no `play()`, `pause()`, seek, `playbackRate` or `muted`. Its speed is read from it and kept.
- It leads. The other cut needn't have a stream yet: it shows "Loading…" over a still (black if it never had a picture), and joins on the right frame, moving, when it's ready. Until that first join the leader is never made to wait, however long the other takes; after it, the usual rules apply.
- Where the other cut has nothing to match, it goes to its last matching picture and says so.
- It returns `false`, and only selects the cut, if the element isn't playing.
- Independent, only that cut's own transport takes it.
- `close()` doesn't touch the elements, so a picture can be handed on again while it plays. `release()` stops both.

#405 starts the earlier cut itself on a handover ("Earlier cut held until the next match"): `adopt` replaces that; the two shouldn't both do it.

## Tests

`lib/__tests__/twin-transport.test.ts` (simulated players) and
`e2e/players/gang.spec.ts` (Chrome and WebKit), which reads the picture numbers
off both screens at every refresh.

### Checking Gang loops in Picture Changes

Set In and Out around a removed shot, turn on Gang and Loop, and play from In. Both pictures should return to their matching first frames together. A brief pause on the pair can occur while the players seek. During a shot with no counterpart, the other side holds its last matching picture. Check that it resumes when matching footage returns.

Repeat from midway through the range and with the other cut leading. Change In and check that neither side flashes the previous loop's starting picture.

For a heavier decoder test, run `python3 e2e/players/fixtures/cuts/make.py "$OUT" --1080p` in a temporary fixture directory. This generates just the old and new 24 fps cuts with motion, picture codes and separate tones. Substitute those two directories for the 24 fps pair in the local test harness and run the Gang tests. Check the time spent on the first frame separately from the time a still remains after a trim. A held picture is excluded from the moving-frame agreement score. The sound switch test checks mute states. Listen separately for clicks.

On engines that allow speed trimming, Gang compares a short moving average
of each video's frame callbacks against its media clock. Only after five
recent samples on both sides can this bias a silent follower at normal
speed, by at most 0.55 frame. It drops out near edits and after stalls.
The cut map, seek positions and loop marks keep using the original clocks.
A callback is a timing hint. Verify with the visible numbered frames.
