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
