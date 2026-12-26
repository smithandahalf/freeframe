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

## Further players for the cut that follows

Off wherever `host.decks` isn't given or `spares` is 0: then everything above holds as it stands.

One player can't be at two places, so at each edit the cut that follows held its last matching picture while it moved: 0.5 to 0.7 s in Safari's engine, and a shot shorter than that wasn't seen at all. `lib/twin-relay.ts` gives that cut three more players of the same film (`spare-video.tsx`), silent and under the pane's own picture.

- Each is given the next stretch of the map up to 4 s before it comes, put in the film ahead of it, started so that it runs in step with the leader, and checked against the leader's clock at least 0.2 s before the edit. It's then on the right frame, moving, as the edit comes.
- It's shown only once it has drawn a picture of its own stretch. Until then the still of the last matching picture is up: a frame or two. One that is out of step is never shown; if none is ready, the still stays, as before.
- What decides is the pictures, not the clocks: a player is shown only when the frame it says it drew goes with the frame the leader says it drew (`requestVideoFrameCallback`), as either clock can be a beat out for a while in Safari's engine.
- In Safari's engine a player with a sound track, even a silent one, starts on the beat of the sound output, some 250 ms after it's told to, and holds the page up as it does; one without started in 2 to 33 ms on the Mac Studio. So all but the first are given their film without its sound: `lib/without-sound.ts` renames the sound's boxes `free` in each fMP4 segment as hls.js loads it, and nothing moves. (Switching the track off with `audioTracks` does as well for the start, but the picture then stops at the next segment.) The first keeps its sound, to start with the leader at Play. The picture of one without comes a moment after its clock, which is learnt. Films that aren't fMP4 keep their sound, and the slower way.
- If a player's pictures stop going with the leader's while it's on screen, a still takes over after 150 ms, and another player.
- The film is fetched once for all of them: `lib/film-pieces.ts` keeps the segments as they come (80 MB at most, those nearest the playhead), the pane's own player's too, and two that want the same one wait for one fetch. The browser's cache can't be relied on for it: Safari's engine fetched segments of a real film's size (2.5 MB) again a minute later, and each of the API's processes signs its own addresses. The pane's own player loads just as it did, and nothing it asks for comes from there. The others start loading once it has begun to.
- The leader isn't touched, and its film is loaded first: the others load only some 6 s ahead, at the quality the pane's own player has.
- Stopped, the pane's own player is put on the frame and shown, and the others stop. Stepping, scrubbing, J/K/L and Independent never use them.
- A match of a few frames (fewer than 3 at 24, 6 at 59.94) can't be shown as it plays, as a picture has to be drawn before it's put up and covered before its last goes: the last picture stays, and no player is kept from what follows for it. Stopped or stepped to, it's exact.
- One without sound that's part of a frame out is brought in by its speed while it's hidden. If pictures are out by more than a frame for much of the time all the same, the machine can't keep so many players in step: taking turns is given up until the page is opened again, for the way above.
- They go with the pane: off the page, every one lets go of its film (`gang.spec.ts`, taken off and put back over and over). The panes' stills, theirs or not, are given back at once too (the canvas is made 0 by 0): Safari's engine otherwise kept some 8 MB each at 1080p long after, and grew with every visit.
- They are only made in Safari's engine (the Mac app, Safari). In Chrome one player gets to the next shot in a tenth of a second; three more were hardly better, and worse on a slow machine. `spares` says otherwise, for the tests.
- They are only made for the pane that is silent in Gang, and kept while it's Independent, so that they're there as it's ganged again. Where the silent cut leads (a removed shot picked in it), the old way is used.
- `Pane`'s handle has `decks()` and `front(i)`; the pane's `video()` is always its own player, `data-spare` marks the others. **Anything that takes "the" `<video>` of a pane must not take one of those** (`video:not([data-spare])`).

`lib/twin-coverage.ts` says how much was seen together, for the tests and the lab: of the time played, how long the picture that belongs there was up (within a frame), the longest it wasn't, and the matching shots never shown moving.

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

`lib/__tests__/twin-transport.test.ts` and `twin-relay.test.ts` (simulated players), and
`e2e/players/gang.spec.ts` (Chrome and WebKit), which reads the picture numbers
off both screens at every refresh.
