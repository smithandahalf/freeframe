# Workspace editorial tools

## Start from a cut

Open project search with ⌘K or Ctrl-K. Enter a search phrase or type `>` to filter the tool list without sending a search request. Cut tools appear when the address identifies an asset. Dialogue and comment results include the version returned by search. When the current URL contains a version, Review and Transcript commands carry it over.

**Session list** is a temporary checklist for the current project. Add notes, mark items complete and remove items. Undo and redo operate on the last 50 list edits. A new change after Undo starts a new history. Export TSV before reloading, signing out, closing the tab or leaving through a full page load. The list stays in application memory and is private to this session. It does not create assignments, change tracker data or upload library files.

### Spot music and effects

1. Pause on the intended picture in Review. Open **Session list** from project search and choose **Pin for spotting**. Check the cut name, version and elapsed seconds. Pinning is available when the player and page refer to the same asset.
2. In the same tab, choose an SFX file or region and press **Spot sound**, or select music and press **Spot selection**. Check **Add to project at** to use the pin. Without a pin, standalone libraries use a separate session list.
3. Type a placement note and press **Add**. Review the list and export TSV. The pin is a reference to the time the list opened. It does not follow playback. Unpin when done.

## Move from one cut to the next

Open the comparison summary on the VFX tracker or music cue sheet. Expand **Review carry-forward**. Start with **Needs checking**, then review changes and removals. The list shows previous and current record frames and the length change in frames. A dash means no position was supplied. Repeated placements are separate when the import provides per-use keys. The list only contains entries supplied by the comparison, so unchanged uses may be absent.

**Queue review** stages the filtered entries for the session list. **Export TSV** outputs all filtered entries, including those beyond the visible page. Neither action accepts a match. Use the existing pairing control to correct a link. Treat the export as a change report, not a complete pull list.

## Review people and scripts

In Character Lab’s cast view, filter by outstanding face or voice checks, project library membership or missing active references. **Most to check first** shows characters with outstanding suggestions. Counts describe references available to the current cut. They do not grant project access or start recognition. Existing pairing, sharing and confirmation rules still apply.

In the screenplay writer’s scene navigator, combine text search with a breakdown filter. Counts refer to dialogue and action blocks. Page spans count pages touched, including partial pages. A scene with no dialogue blocks may still contain sound.

## Edit a title

Expand **Text layers** below the preview. Edit the role and enter one name per line. Leave the names field to apply the changes. Use the arrows to reorder credits. Text belongs to the card. Placement and styling belong to the look. Choose **Style separately** before changing a shared look if the change should affect just one card.

**Adjust on frame** moves the complete block. Its anchor snaps within five displayed pixels of a centre guide. Hold Option or Alt to bypass snapping. Focus the frame handle and use arrows to move by 0.1 percent of the frame, or Shift with arrows for one percent.

## Undo a shared field

Open **Tracker links and change history** from project search. Filter the latest 300 entries per selected area by editor, field, target, date or value. Export the filtered results to keep a record.

Owners and editors can undo the latest eligible edit to a shared VFX description, status, vendor, due date or notes, or to a music source title, composer, publisher, PRO or licence status. Confirm the target and prior value. The edit affects every use of that shot or source in this project. It creates an inverse entry that can itself be undone.

The server checks the project role, locks the target and verifies the current value and history before applying a change. Missing targets, conflicting edits and ambiguous timestamps block restoration. Custom columns, individual cue edits, title summaries, hidden states, handles and potentially truncated history stay read-only here. Use each tool’s own undo or version controls for other edits.

## Mac reconnect

A hostname lookup failure shows network guidance. Pause retries to inspect the address, or resume to restart the 15-second countdown. An online event triggers an immediate retry unless paused. Change server pauses the countdown. This feature needs a new Mac app build.

## Prepare a turnover checklist

Open **Turnover** in VFX, Music, ADR, Continuity or Titles & credits. The panel starts with the rows in the current tool list. Clear filters in that tool first if you want the whole list. The Cut List's AAF and EDL exports remain under Share & export.

| Tool | Group by | What to check |
| --- | --- | --- |
| VFX | Vendor | Pending approvals, requested changes and missing vendors on open shots |
| Music | Composer | License status and missing attached masters. Older cuts omit the master check when attachment data is unavailable. |
| ADR | Actor | Lines awaiting recording, recorded lines awaiting review, missing actors and placement warnings |
| Continuity | Story day | New, moved, unplaced or reshot scenes and timed scenes without a story day |
| Credits | Section | Empty cards, blank name fields and repeated credit text in a section |

These prompts use existing fields. They cannot verify rights or delivery. A repeated credit can be intentional. **Locate** returns to the corresponding item or picture when available. It does not change the record.

Choose **To check** or a specific reason. Search across notes, timecodes and names. Select individual rows across pages or select all matches. Changing a filter clears the selection. Without a selection the actions cover every matching row.

- **Copy counts** puts the tool, source and counts on the clipboard. A single item can have several flags.
- **Export TSV** downloads a spreadsheet with details including notes. Check the contents before sharing.
- **Session list** opens a private checklist. Press **Add** to include the batch. Repeat in another tool in this project and tab to combine batches. Export the session before reloading or signing out.
