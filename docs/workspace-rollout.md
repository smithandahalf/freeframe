# Making Workspace the FreeFrame interface

This is a rollout proposal. Publishing #405 to the preview does not change the production default.

## Start with one development target

Use the workspace layout for new interface work now. Codex owns implementation, test coverage, fixes and integration on `codex/preview-workspace`. Keep the shared player, API and data model usable from both entry points through the transition. Limit legacy-only work to urgent regressions. Track unfinished playback branches separately and review their actual diffs before integration.

Claude independently reviews a specific commit, reports reproducible findings with expected and actual frames, and checks the fixes on the next commit. Include the cut format, route, player engine, browser, frame rate, load conditions and timecode. Use synthetic fixtures in public reports. No parallel edits, pushes, merges or deployments from the reviewer. Michael approves promotion and deployment separately.

## 1. Make the production route work

- Inventory every check of `NEXT_PUBLIC_BASE_PATH` and `/workspace-preview`. Separate URL construction, feature availability and preview diagnostics. Run the same components at the root and the preview prefix. Keep an instance-level rollback switch for one release.
- Verify signed-in, read-only, guest and tracker-link permissions. Test saved links, Review app deep links, browser history, fullscreen return, cut selection and per-tool scroll and playhead state at both paths.
- Provide the authenticated transcription, music upload, speaker approval and character library services on the production route. Check background jobs, worker reachability and recovery after a restart. Prevent duplicate workers or competing writers.

## 2. Rehearse with a restored copy

Back up the project database, media references, character library and its encryption material. Validate a consistent restore of `freeframe-workspace-library` including `characters.sqlite`. Account for pending work in `freeframe-workspace-studio`. Inventory device-local reports, pairing and browser settings before retiring the preview URL. Keep the original data available until counts and sample edits match. Check an older cut without an AAF and a newer cut with one, including individual corrections, ignores, representative faces, speaker removals and music assignments.

Use isolated test data for write tests. The NAS preview shares live project data. Verify that working in one tab cannot duplicate a job or overwrite another reviewer's corrections.

## 3. Decide whether to promote

- Run the production build and the prefixed build through the same workspace tests. Compare large tracker load times, repeated tool switches, memory and scroll restoration with the current preview.
- Check first and last pictures, paused seeks, loops, sound and changes of player in Chrome, Safari and the Review app on Mac Studio 2026. Include cold streams, older B-frame media, all supported frame rates, rapid changes and a real 1080p longplay. Record any mismatch and resolve it before promotion.
- Require green checks on the proposed merge, independent review, a restore rehearsal and Michael's approval. Keep unverified Gang and paused sharpening changes separate.

## 4. Switch and retire

After approval, merge the reviewed workspace into the release process. Test the production route with a small internal group first. Deploy a validated stable release in a separate maintenance window. Keep the preview as staging for the same interface. Monitor failed saves, jobs, access errors, wrong pictures and latency. On regression, switch the entry point back and preserve all new edits. Avoid restoring an old database over newer work. After a full stable cycle and a verified rollback window, retire the legacy interface and preserve old links.

## Current rehearsal setup

Start new interface work on the Workspace components. Test each change at both addresses. Keep preview-only diagnostics separate from user features.

The root build can opt into the Workspace integrations with the build argument `NEXT_PUBLIC_WORKSPACE=1` and an empty `NEXT_PUBLIC_BASE_PATH`. The default stays off. The existing preview remains enabled at `/workspace-preview`. Other prefixes keep their current behavior. The switch controls the integrations that used to depend on that prefix. It cannot reverse unrelated layout changes already on the branch. Keep the previous web image for rollback.

During rehearsal, both web addresses must reach the same HTTPS origin and the existing private service through `/workspace-preview/api/`. The main `/api` goes to FastAPI. The Studio helper requires direct requests and rejects redirects. Leave the preview service, its private speaker service and both persistent volumes running. Maintain the existing authentication and editor checks. Never start two processes on the same Studio spool. Before retiring preview, separate the service from the staging UI, keep its existing endpoint and verify pending jobs on a restored copy.

### Evidence to collect before switching

1. Keep the original browser profile or Review app, account, server origin, project, asset and version IDs. For each important cut open **Characters → Advanced → Check saved work**. Compare the counts at both addresses. Check an individual correction, an ignore, a portrait, a manual face position and a wardrobe match in the actual cut. A missing project receipt means the local edits may be the only copy. Investigate missing data in the original app before proceeding. Do not clear site data, forget the report, unpair or run a replacement analysis.
2. Back up and restore the primary database, object storage and configuration to an isolated environment. Confirm manual transcript and speaker edits, continuity corrections, cue sheets, music assignments, comments and sharing permissions. Preserve the original JWT secret separately with restricted access. The encrypted library depends on it.
3. From a checkout containing the backup tool, run `bash nas-workspace-backup.sh /absolute/private/backup/directory` on the NAS. The directory must already exist outside a public or synced folder. It uses the running private service to snapshot the encrypted SQLite library and reopens the saved copy in temporary storage. It checks integrity, decrypts every record and prints aggregate counts. The result must be a verified file, never a partial file. Keep a protected copy on separate storage. Compare counts with the original project. This covers shared links and cut decisions only. Project IDs and record IDs remain visible in SQLite, so protect the entire backup.
4. Preserve the original Studio pairing and local encrypted project vault together with its key in protected storage. Verify a copy while idle. Keep the NAS Studio job volume intact and drain pending jobs. A code backup alone cannot recover these records. Browser-local reports, position patches, portraits and non-exportable pairing keys also depend on the original browser data. Verify that the original profile can still open the reports.
5. Keep the current interface available until these checks, independent review and rollback rehearsal are complete. No live data conversion is needed for a same-origin path change.

For automated checks use the generated `workspace-preservation.spec.ts` with `WORKSPACE_PREFIX=/workspace-preview` or `WORKSPACE_ROOT=1` for a root build. It seeds a disposable browser profile, keeps private services offline and verifies the stored report bytes after reading the cut.
