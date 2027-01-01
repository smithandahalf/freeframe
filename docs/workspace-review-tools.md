# Reviewing changes and shared samples in Workspace

## Checking a recut in Workspace

In Picture Changes, open **Review changes** and select VFX. **Verify handles** means the delivery offset cannot be trusted for this cut. A manually set offset can belong to an earlier cut even when the displayed record times match. Compare the first and last required frames against the delivery. **Verify source limits** is a separate check of the original media, especially when a shot has been assembled from several pieces. The tracker summary alone cannot prove that those frames exist.

On desktop WebKit, Workspace requests shorter audio buffers when you scrub or start playback with the keyboard. The player still uses its own audio output. If the browser declines, playback continues with ordinary timing. Picture Changes also keeps ordinary timing when either cut is above 30 fps.

In Gang, release the playbar at the desired frame and press Space. If earlier drag positions are still loading, the final position takes priority. Both viewers wait for the selected pair before playing. If a segment is slow to load, both may pause briefly to keep the two pictures together.

When testing Gang, switch sound during playback and across an edit. A speed adjustment on the silent side should end before you hear that side. Compare visible alignment and the time spent showing stills separately. A still during a removed shot may be intentional.

## Recovering a viewer

If a protected stream fails to open, Review tries again automatically. Choose **Retry playback** to try immediately. Open **Playback health** on the affected viewer to see where loading failed and how many retries it made. **Copy report** copies the stage and retry counts without file names or playback addresses.

In Picture Changes, select a change while the viewers reconnect. The latest selection replaces any earlier one. When both pictures are available they land together, paused. Press Play when ready.

## Review with another editor

Open the same project and cut version, then choose **Characters → Saved identifications for this cut**. Use **Refresh project** if the other editor has just saved. The list also refreshes when the window regains focus. Each analysis has its own list. Search by name or switch to Faces or Voices. Select a time to jump to a face or play a saved voice interval.

Browsing shared samples uses the existing project permissions and requires no Studio pairing. It uses saved names and times with the cut you already have access to. The original scan stays on the device where it ran. If sync is pending, check the originating device before relying on the shared list.

## Review suggestions efficiently

Choose **Sort by time** to review a scene in sequence. **Reference + confirmed dialogue** narrows suggestions to samples where a project or similar sample match agrees with a confirmed speaker at that time. This is supporting evidence only. **Conflicting assignments** isolates samples that require an individual decision.

**Play clips on page** stops if playback is interrupted. Only finished clips and loaded face previews qualify for bulk selection. Check the selected names and click **Confirm selected** before switching pages or filters. Playing clips alone saves nothing.

## Placing script action

Open **Transcript → Screenplay** and turn on **Script action**. The reader groups action in script order into one block at the front of each matched scene. Dialogue stays in cut order. Manually placed blocks stay at their chosen lines. Omitted scenes and standard PDF revision headers are excluded from the reader. Manually edited headings take precedence over script headings. Written screenplays provide typed action paragraphs. PDF paragraph detection depends on line spacing and character cues in the extracted text. Scenes without a reliable script link stay blank. Edit the description of what actually appears on screen in **Continuity**.

Select **Arrange action** to show a handle for each block. Drag the block to the upper or lower half of a dialogue line. Choose **Done arranging** to hide the handles. You can also click the paragraph, search the cut by speaker or dialogue, then choose **Before** or **After**. The curved arrow returns a moved paragraph to its heading. These placements are shared for this cut. They leave dialogue timing, script text and Continuity summaries intact. If a paragraph changes or its target line disappears, check its placement again. Moving a scene heading still changes the shared scene boundary.

## Designing a title card

In **Titles and credits**, select a card. The preview shows how many cards use the current look and whether it also styles the end crawl. Choose **Style separately** before changing a shared design to give one card its own copy. **Shuffle** previews a new look. Under **Apply look to**, choose **This credit**, **Entire group**, or **All credits**. Group and page changes replace individual style assignments and set the group defaults. Undo restores them together. Use **End crawl** separately for rolling credits. **Back to its look** leaves the preview without deleting the new look.

**Choose cut** lists uploaded project videos, including stacks in folders. Choose a ready version. **Current** identifies the current video and **AAF** marks a known import. An AAF is optional. Scrub to a frame and choose **Pin to this card** to save it. Previewing another cut leaves the pin intact until you choose **Replace pin** or **Unpin still**.

Choose **Adjust on frame** to move, scale or rotate the title. Use the nine positions for a starting point, then enter exact values beside the sliders. **Safe guides** shows a 10% inset and centre lines. The warning uses the rotated text bounds. Check shadows and individual glyphs visually. Guides stay out of PNG exports.

## Finding a row without changing playback

Choose **Find** in VFX, Music, ADR, Continuity, Cut List, Opticals or Picture Changes. Search across fields in any order, or enter **#232** for the 232nd row in the current filtered list. Press **Enter** for the next match, **Shift+Enter** for the previous one and **Escape** to close. The list scrolls to the row and highlights it briefly. Playback, selection and filters stay as they were.

In Screenplay Writer, open **Scenes** and search for a scene number, heading, synopsis, character or dialogue. Words can come from different lines in the same scene. Press Enter to open the first result. The sidebar highlights the scene containing the current line. Script Map searches its scene IDs, headings, script names, cast, evidence and mapping notes within the selected filter.

## Finding music and effects

Music Library search can combine the title, composer, publisher, collection and file names. In SFX, remove individual filter chips or choose **Clear search and filters**. Typing a new query leaves **More like this**. Changing the search or filters clears the group selection. When every selected file has a known length, the total appears beside the count.

**Transcribe again** keeps action placements for the same cut. A placement follows a line whose words still match at the same start time, or a unique match if the time shifted. Ambiguous or missing dialogue returns the action to the heading for review. Starting fresh deliberately clears placements. A new cut starts with its own placements. Switching from Script Map to a newly created Continuity sheet can change the scene IDs, so review placement after the switch.

## Listening in Music

The row play button auditions the edited cue. Temp and Master play the full file. The strip stays below the picture as you scroll. Close it to return to the cut timeline. WAV previews can fill in from left to right while loading. The full decode is still required to hear AAF edits, and some formats show their waveform only after decoding.

## Moving between tools

Open **Workspace** on a cut for keyboard shortcuts, project tools and **Compact tool tabs**. In project search (⌘K or Ctrl+K), choose a category to narrow results. Type **>** for tools only. Try **>faces**, **>gang**, or **>sfx**. Star a tool to move it up for this session. The transcript, character and screenplay shortcuts carry the version in the current address.

The **Session list** can filter by source, text and completion status. Use **Top** to prioritize an item, **Edit** to revise a note or direction, or **Clear done** to remove completed entries. Undo restores the last change. Export includes the entire list, including filtered items. Reloading or signing out clears this private list.

### Placing action in Transcript → Screenplay

**Follow script** keeps the spoken lines in cut order. For linked scenes it uses distinctive dialogue to place headings and opening action, grouping repeated appearances of a scene. A short lead-in can stay with its dialogue. When dialogue is inconclusive, the reader uses the longest matching section consistent with nearby script anchors. **Continuity breaks** shows the underlying picture-based rows, including repeats. Neither view rewrites your sheet.

Choose **Arrange action** to drag an action block or click it and choose a line. Search beyond the current scene if necessary. Use the trash button to remove the block from this cut’s screenplay. **Removed action** lets you restore it, including any saved placement. **Done arranging** hides the controls. The linked script, spoken lines and Continuity descriptions stay intact. Editing or moving a scene heading with the existing scene editor still updates the shared Continuity break.
