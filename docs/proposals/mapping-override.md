# Proposal: choosing how a cut maps onto a picture at another rate

Status: **proposal, for review**. Separate from #384, which decides from
evidence and says when it assumed.

## The problem

When a version's picture has a different timecode base from its AAF (a
25 fps copy of a 24 fps cut), the tools must know whether the copy keeps
running time or was speed-conformed frame for frame.

#384 decides only when the picture's length rules one out. Otherwise it
assumes running time and says so. Editors know which it is, so they
should be able to say.

## Where

In the existing **picture sync** controls: the Cut List's sync check
(`SyncCheck` on the sync page), where an editor already sets the frames
the picture runs late against the AAF. The mapping is the same kind of
fact about the same pair (this cut, this picture), and it is shown where
it matters.

The control appears only when the bases differ, as one line under the
sync result:

> Picture 25 fps, cut 24 fps: **Running time** · Frame for frame (speed-conformed) · Decide from length

- **Decide from length** (default): today's behaviour, with the note
  saying "assumed" when nothing decides.
- **A choice set by hand** is shown as "set by <name>", and the "assumed"
  note goes.

## Storage

- One nullable column, `rate_mapping varchar(8)`, on `edit_imports` and
  `edit_import_snapshots`, next to `frame_offset` (the picture sync), so an
  older cut keeps its own choice.
  - Values: `elapsed` or `frames`. Null means decide from length.
- The imports have no general settings field to put it in without a
  column, so this needs a migration.
  - The migration is additive and nullable.
  - It is best made together with the frame-rate metadata migration
    (frame-rate-metadata.md), with the same safety and rollback.

## How it flows

- The import summary (`EditImportSummary`) carries `rate_mapping`.
- `recordClock` already accepts `mapping` on the picture side; the client
  passes the import's choice. Review's panels, the standalone tools, share
  links and tracker links all read the same summary, so they agree.
- **Server-side seconds** (tracker links' `start_t`, conform): they use the
  same rule, ported to `services/frame_rate.py`.

## Permissions and history

- Editors who can change picture sync can change this.
- It is recorded in the activity log like a sync change.
- Older cuts keep the choice they had.

## Tests

- A unit test for each choice.
- The integration test from #386, with the choice set: the frame must
  agree in Review, every workspace and the links.
