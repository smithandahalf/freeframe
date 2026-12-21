# Proposal: storing frame-rate metadata at ingestion (with the AAF edit-rate migration)

Status: **proposal, for review**. Nothing here is implemented. It needs a
database migration, which needs explicit approval.

## Why

- Today `MediaFile.fps` is one float taken from the stream's `r_frame_rate`.
  The exact fraction, the average rate, interlacing and the frame-rate mode
  are worked out lazily, on a version's first view (#385), and kept in Redis
  for 30 days.
- `EditImport.fps` and `EditImportSnapshot.fps` (the cut history) are integers (the timecode base).
  A 23.976 sequence is stored as 24.
- Storing both properly at ingestion makes the answers permanent. They no
  longer depend on a cache, and every tool reads the same values.

## Storage

**New nullable columns on `media_files`.** Nothing existing changes meaning.

| Column | Type | Meaning |
|---|---|---|
| `fps_num`, `fps_den` | integer | Nominal rate as ffprobe reports it (`r_frame_rate`). |
| `avg_fps_num`, `avg_fps_den` | integer | Average rate (`avg_frame_rate`). |
| `frame_rate_mode` | varchar(16) | `constant`, `variable` or `unknown`, with #385's rules. |
| `field_order` | varchar(8) | `progressive`, `tt`, `bb`, `tb`, `bt`, or null. |
| `frame_rate_checked_at` | timestamptz | When it was read. |

`fps` stays as it is, so old readers keep working. New code prefers
`fps_num/fps_den` when present.

**New nullable columns on `edit_imports` and `edit_import_snapshots`:**

| Column | Type | Meaning |
|---|---|---|
| `edit_rate_num`, `edit_rate_den` | integer | The AAF sequence's exact edit rate (from the composition mob). |
| `tc_base` | smallint | The timecode base, as today's `fps`. |
| `tc_drop_frame` | boolean | Whether the sequence's timecode is drop-frame. |

The integer `fps` stays for compatibility.

## Ingestion

- **Video:** the transcode task already runs ffprobe (`parse_probe_metadata`).
  It would also read `avg_frame_rate`, `field_order` and a 120-packet
  timestamp sample, the same reads the #385 timecode probe does, and write
  the new columns.
- **AAF:** the importer already opens the sequence. It would also store the
  composition's `EditRate` as a fraction, plus the timecode track's base and
  drop-frame flag.

## Existing uploads

- **No reprocessing and no bulk scan.** Rows start null and are filled
  lazily.
  - A video row is filled the first time the timecode answer probes it (the
    #385 path), by writing the result to the row as well as to Redis.
  - An AAF row is filled the next time that AAF is re-imported.
- **Optional backfill command,** run only by hand and with approval: an
  admin task like the existing `reprobe` maintenance task.
  - It reads headers only (no decode), is throttled, and is resumable by
    `frame_rate_checked_at`.
  - For AAFs it can re-read the stored AAF file, if the original is still in
    storage. It never re-imports or changes cuts.
- **Until filled,** everything behaves exactly as now: #384's rules with the
  integer AAF rate, and #385's cached answer.

## Migration safety

- **Additive only:** new nullable columns, no defaults that rewrite tables,
  no index needed.
  - On Postgres, `ADD COLUMN ... NULL` is a metadata-only change.
  - It is applied by the normal Alembic upgrade at deploy.
- **No reads depend on the columns** until the code that writes them is
  live. Ship in two steps:
  1. the migration plus writers;
  2. readers that prefer the new values, falling back as today.
- **Tests:**
  - a migration up/down test on a real Postgres (the `real_db` fixture);
  - the existing mocked tests with the new fields null and filled;
  - a test that old rows behave unchanged.

## Rollback

- **Code:** revert the readers first. The fallbacks are today's behaviour.
- **Schema:** `alembic downgrade -1` drops only the new columns. No existing
  data is touched, because nothing was rewritten.
- **Data:** the new columns are derived from the files and the AAFs, so
  losing them loses nothing. They can always be read again.

## What it unlocks

- Exact AAF rates when picture and AAF bases differ (the last approximation
  left in #384).
- Variable-frame-rate warnings at upload, not just after first view.
- Drop-frame for markers from the sequence itself.
