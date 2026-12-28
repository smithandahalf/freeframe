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
