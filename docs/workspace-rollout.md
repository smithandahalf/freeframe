# Making Workspace the FreeFrame interface

This is a rollout proposal. Publishing #405 to the preview does not change the production default.

## Scene corrections and playback checks

On a busy tool switch, the inline player may hold the selected first frame for up to 150 ms extra while waiting for a timely refresh. The WebKit fallback only samples a moving clock before the last 1.5 frames. A full page stall can still delay all callbacks. Check the first play and the replay from Music and ADR. The Chromium audio meter uses the rendering thread and the same 256-sample peak windows as before. Check actual sound separately in Review.

During Cut List recovery, test a seek before the previous decoder has cleared its ready state and repeat the reset before the new source opens. A jump to zero must survive both. A different player or an external source must retain control of its own media.

Check the Mac shot ending job on the pilot revision. It uses synthetic 23.976 fps H.264 video with AAC bursts and checks the displayed clip name, short shots and a delayed stop. It does not verify speaker output. In Review, replay 7- and 35-frame shots and check for a backward flash as the still clears. During recovery, seek to frames 0, 3 and 47, then try 47 → 0 → 3 in quick succession. Confirm the picture and clock settle on the last selection before replaying.

With a Continuity sheet for the current cut, drag a Screenplay heading to the upper or lower half of a dialogue block. Check the insertion line, quoted dialogue and timecode, then choose **Move scene**. Cancel to leave the sheet unchanged. The preceding scene follows when it shared the moved boundary. A break cannot cross another scene. The original transcript, screenplay, AAF and recognition decisions stay intact.

Verify the saved break in Continuity and the character scene list after reopening. Script Map keeps its estimates and links to the Continuity range when the association is unambiguous and the times differ. Create a Continuity sheet first if only estimated headings appear.

For the synthetic seven- and 35-frame VFX checks, run the player harness with `SHOT_BURSTS=1 SHOT_SHORTS=1` on the Playwright command for `workspace-shot-end.spec.ts`. Check the first two visible frames and the final frame in both browsers. For AAC shots keep the media clock within one packet of Out. Chromium also measures the final tone and checks for at most four trailing 256-sample blocks at 48 kHz. WebKit checks the clock only, so listen for truncated or trailing audio in Review. In Picture Changes, hover, jump and immediately press Space. Verify the selected pair and check that Shift-drag still marks without seeking.

## Release checklist

1. Freeze a preview revision for review. Use Web in Review and the browser. Keep Native Lab separate. Codex fixes blockers and Claude checks that exact revision independently. Defer new features until the switch is verified.
2. During the root rehearsal, verify that the opt-in overlay sets `NEXT_PUBLIC_SECURE_PLAYBACK=1` and routes both `/api/workspace-playback` and its media subpaths to the web service. Test HTTPS both directly and through a trusted TLS terminator forwarding to Traefik on port 80. Keep the browser on HTTPS in both cases. Test renewed and expired access, access revocation, wrong versions and restricted share links. Verify playback with the preview stopped.
3. Restore isolated copies and compare counts and representative edits. Test one complete review session on each Mac, including a seven-frame and a 35-frame shot, the following shot, loops, saves and reopening from an old link. Record the exact candidate, previous image and rollback steps. Verify that the previous image IDs are still available and that the running services and configuration remain unchanged after rehearsal. An inventory check does not exercise the actual switch back.
4. After green checks and approval, pilot the stable candidate with internal reviewers. Make Workspace the default only after the pilot passes. Switch back immediately on wrong pictures, lost edits or broken access. Preserve newer writes. Resume feature development on Workspace after verification and keep the old interface available for one release cycle.

## Old links during the pilot

Use the same HTTPS origin in Review. When the separate preview stops owning its route, the root Workspace redirects old project links temporarily and keeps their query string. The redirect covers only project pages. It does not forward the preview API, move browser storage across origins or redirect the Studio polling service. Keep the preview relay available for existing workers until their endpoint is verified separately. Check a bookmarked cut, a paired browser profile and a saved scene break after reloading. Disable the root Workspace flag to remove this redirect during rollback.

## Keeping a validated NAS installation current

Keep the preview and production on separate update branches. Set a single plain
`UPDATE_BRANCH` in the private NAS `.env.prod` to the validated branch. The
server compares against this branch and queues it for the DSM watcher. Workspace
rejects an explicit update to another branch. Keep the watcher scheduled at
boot. Set `MAC_APP_UPDATE_BRANCH` if Review app artifacts come from a different
branch. Check the displayed revision after the web, API and private service
pass health checks. A failed health check after restart needs operator review.

For a pilot using the existing `freeframe-workspace-studio` queue, also set
`FF_KEEP_STUDIO_QUEUE=1` before enabling Workspace. The extra Compose overlay
requires this external volume and preserves the paired worker's queue across
updates. Stop the preview writer before starting production. Leave the library,
encryption settings, nightly backups and browser profile intact. Keep a separate
verified backup of the queue and the database. Missing volumes stop deployment.

## NAS pilot and rollback

Both **Update now** and SSH start the copy of `nas-update.sh` already on disk. First install a release containing the updated script with Workspace **off**. Keep the preview separate. The production updater rejects the preview branch. Use `nas-workspace.sh` for that branch.

Before the first release update, run `bash nas-update.sh --check-workspace-off` from the prepared release with the NAS Compose files and settings in place. This checks the off flag, required deployment files and Compose service list. It does not fetch, build, restart services or test playback. Keep Workspace off during this first update. Repeat the check on the installed release before enabling the pilot.

Keep the preview queue volume and original paired browser profile. A completed library enrollment can remain queued even after polling. Check its project library status on the paired device before switching. Preserve an independent private copy of the encrypted response and metadata if still pending. A copy alone does not import the result into the official queue.

1. Rehearse on an isolated stack first. Put the restored external volume name in `FF_WORKSPACE_LIBRARY_VOLUME` in its private `.env.prod` because sudo can discard shell exports. Check the resolved Compose configuration and the database and storage targets. Keep `NEXT_PUBLIC_BASE_PATH=` empty.
2. Before the approved switch, record the previous images and configuration, verify the database restore and independent nightly Character Lab backup, and retain the original encryption secret in private recovery storage. Finish uploads, transcription, Studio jobs and Live Room sessions. Pause edits in both interfaces.
3. Only for the approved pilot, set a single plain `NEXT_PUBLIC_WORKSPACE=1` line in `.env.prod`. The updater adds the Workspace overlay after the NAS override. It builds the candidate and uses its private service to take an encrypted snapshot, check the existing library and compare every record and revision. A failed check stops before Compose restarts services. Resolve the mount, key or concurrent edit before retrying. Never restore a partial file.
4. Keep the verified `backups/workspace-*/characters.sqlite` private. These per-update snapshots are separate from nightly retention. Check service health, HTTPS playback, saved work and queues at the root with the preview offline. Keep the backup worker running.
5. To roll back, drain jobs and writes again, set `NEXT_PUBLIC_WORKSPACE=0` and redeploy the previously validated configuration and images. Keep the database, library, queue volumes and browser storage intact. Do not remove orphans or restore an old database over newer work. Recheck existing records at the original address.

## Playback recovery

If a decoder closes while a shot is paused at its last picture and the stream stays disconnected, the player makes one attempt to reopen at the saved position. A new selection, seek or play takes priority. Check this after a quick Cut List replay and confirm that the picture still matches the playhead after a second.

If the first request fails, check the message in the affected viewer. Restore connectivity or sign in again as needed, then choose **Retry playback** (or **Try again** in a shot). A successful renewal can also open a missing picture automatically. Normal playback can resume at the saved point. If the decoder has to reconnect during a bounded shot, start the shot again to play it with its original Out point.

## Playback acceptance before the pilot

Build the official root with both `NEXT_PUBLIC_WORKSPACE=1` and `NEXT_PUBLIC_SECURE_PLAYBACK=1`. The build rejects a root Workspace without the second flag. Keep the preview offline during this rehearsal. Use an isolated project and a disposable browser profile.

- Loop the final seven frames in Quick Look and the inline player. Check multiple restarts from In, then disable looping and check the held final picture. Include an older stream and a current stream.
- Deny the initial playback request on both sides of Picture Changes. Restore access and verify both pictures load. Repeat with a single cut and the retry button.
- Deny playlist access until the player reports failure. Restore access and reconnect. The player should request a fresh lease, reopen the same version and return to its position. Check this while paused and while playing. A still-denied request must never open an unprotected source.
- While waiting, switch cuts and verify the earlier response cannot move the new cut. Refocus a healthy player and check that its playlist stays attached. Independently verify saved work after reload.
- Record the tested revision, operating system, player engine, observed first and last pictures and any audio interruption. Keep the candidate in preview if a real-device check is outstanding.

## Start with one development target

Before promotion, run the numbered [shot checks](vfx-playback-check.md) and Gang tests at both addresses. Set `WORKSPACE_PREFIX=/workspace-preview` for the Gang preview run and leave it unset for the root build. Separately test busy 1080p edits, removed shots and loop restarts in Review on the target Mac. Record any drift and how long it lasts. Small synthetic clips alone cannot validate sustained decoding of two full cuts.

In Character Lab, test both “Play just this line” and a queue of voice samples. Each should keep the same video source, play through the line and stop or advance without jumping to zero. Check picture shot playback separately because it still uses exact frame boundaries.

For paused playback checks, scrub repeatedly immediately after playing. Verify both the visible final frame and the exact playhead time after the decoder settles. Check that starting playback cancels any pending redraw. WebKit can report the requested time while displaying an older frame, so use a numbered test clip.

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

### Production rehearsal

For a root rehearsal combine `docker-compose.prod.yml` and the opt-in `docker-compose.workspace.yml` overlay. Use an isolated host, test database, storage and worker configuration. Set `FF_WORKSPACE_LIBRARY_VOLUME` in the Compose shell to the name of an existing restored copy before rendering the configuration. Verify the resolved volume name and encryption settings before starting anything. The default volume name `freeframe-workspace-library` targets live data. A separate Compose project name alone does not isolate it. A missing external library should stop the rehearsal. The overlay enables the build flag, adds a private authenticated API built from the same checkout, and routes the five exact Workspace paths under `/api` to the web service. The HTTPS router also sends the playback lease and media requests there without stripping `/api`. All other API traffic stays with FastAPI. Keep the preview and production project on the same origin for existing Review records.

The official web service has its own Studio queue. Drain pending jobs and collect completed reports before switching. Keep the original preview spool intact for rollback. A priority 110 rule sends the existing Studio helper's exact `/workspace-preview/api/character-scan` address to that same official queue, stripping the prefix internally. This rule takes precedence over preview even when both interfaces are running. Never redirect a helper POST or run two web replicas on the same spool. Test with preview stopped, then repeat with preview running. To roll back, drain the official queue first, remove the overlay, restore the previous image and resume the preview. Keep both volumes.

### Nightly character backups

The NAS preview rebuild installs a separate `freeframe-character-backup` worker. It has no network and mounts the original character library read-only. At startup it catches up on a missed daily copy. It follows the API container's `TZ`, `BACKUP_HOUR` and `BACKUP_KEEP` when present, defaulting to Los Angeles time, 03:00 and 14 copies. It reopens the copy and decrypts every record before publishing under `backups/character-nightly`. Failed attempts retry every five minutes. Rotation applies only to the worker's dated files after verification. Removing the preview leaves the worker in place. After a rebuild check `sudo docker logs --tail 5 freeframe-character-backup` for a dated verification and counts. Include this folder in your protected off-device backup. Preserve the original encryption secret independently. Neither the pairing nor local Review data nor the Studio vault is stored in these files.

### Compare the latest backup before switching

Run this in a reviewed checkout on the NAS with the existing backup worker running.

```bash
sudo docker exec freeframe-character-backup python -B -c "$(cat tools/workspace_snapshot.py)" rehearse
```

The worker checks a temporary copy of the latest nightly file against a read-only transaction on the shared library. Only totals and the comparison result are printed. A false result can reflect later edits even when counts match. Verify a fresh backup before switching. This check covers the shared library only. Rehearse the full database restore on an isolated host.

### Evidence to collect before switching

1. Keep the original browser profile or Review app, account, server origin, project, asset and version IDs. For each important cut open **Characters → Advanced → Check saved work**. Compare the counts at both addresses. Check an individual correction, an ignore, a portrait, a manual face position and a wardrobe match in the actual cut. A missing project receipt means the local edits may be the only copy. Investigate missing data in the original app before proceeding. Do not clear site data, forget the report, unpair or run a replacement analysis.
2. Back up and restore the primary database, object storage and configuration to an isolated environment. Confirm manual transcript and speaker edits, continuity corrections, cue sheets, music assignments, comments and sharing permissions. Preserve the original JWT secret separately with restricted access. The encrypted library depends on it.
3. From a checkout containing the backup tool, run `bash nas-workspace-backup.sh /absolute/private/backup/directory` on the NAS. The directory must already exist outside a public or synced folder. For a custom Compose project, set `COMPOSE_PROJECT_NAME` to its name. The script prefers the running `workspace-private` service and falls back to the labeled preview service when the production service is absent. It uses that service to snapshot the encrypted SQLite library and reopens the saved copy in temporary storage. It checks integrity, decrypts every record and prints aggregate counts. The result must be a verified file, never a partial file. Keep a protected copy on separate storage. Compare counts with the original project. This covers shared links and cut decisions only. Project IDs and record IDs remain visible in SQLite, so protect the entire backup.
4. Preserve the original Studio pairing and local encrypted project vault together with its key in protected storage. Verify a copy while idle. Keep the NAS Studio job volume intact and drain pending jobs. A code backup alone cannot recover these records. Browser-local reports, position patches, portraits and non-exportable pairing keys also depend on the original browser data. Verify that the original profile can still open the reports.
5. Keep the current interface available until these checks, independent review and rollback rehearsal are complete. No live data conversion is needed for a same-origin path change.

For automated checks use the generated `workspace-preservation.spec.ts` with `WORKSPACE_PREFIX=/workspace-preview` or `WORKSPACE_ROOT=1` for a root build. It seeds a disposable browser profile, keeps private services offline and verifies the stored report bytes after reading the cut.

### Playback acceptance checks

For an unmuted VFX check, generate a disposable ladder with `python3 e2e/players/fixtures/ladder/make.py apps/web/public/harness/bursts --audio --bursts` before starting the test server. Add `--b-frames` for older encoding. From `e2e`, run `SHOT_BURSTS=1 pnpm exec playwright test -c playwright.players.config.ts workspace-shot-end.spec.ts --grep 'VFX, opened from review' --retries=0` against the preview build with its usual prefix. Add `SHOT_EDGES=1` to put the Out points on streaming segment boundaries. Repeat with `SHOT_FALLBACK=1` to disable stream trimming. Both engines check the visible picture and playhead. Chromium also checks the louder tone in the last 20 ms. Check sound separately in Review because WebKit can return silence during capture.

With the same synthetic AAC ladder, run `SHOT_BURSTS=1 pnpm exec playwright test -c playwright.players.config.ts workspace-shot-end.spec.ts --project=webkit --grep 'muxed AAC' --retries=0`. During simulated 300 ms and 600 ms stalls, the visible picture should stay inside the shot even if the underlying audio and video clock advances. Test a seven-frame shot with the stall starting 280 ms before Out, and a 35-frame shot starting the stall 450 ms before Out. Check the settled final frame separately. A freeze can hold an earlier picture from the same shot. This test does not establish uninterrupted motion or sample-accurate audio during a stall.

For the seven-frame VFX check, open the mini-player from both Review and ADR. Verify the second picture as well as the first and last. WebKit can delay both refresh and video callbacks while audio continues. Short shots with a protective still now also refresh it from the decoded video for up to 600 ms. This stops once video callbacks take over and never samples within the final 1.5 frames by that timer. A fully blocked page can still delay all JavaScript. Check the rendered output on a Mac and keep the opening and audio limits unchanged.

Run the Cut List test matching `two consecutive decoder resets` in WebKit and Chromium. Both resets must occur before resource selection finishes. Verify that the paused clock and decoded picture both return to frame 15 and stay there.

In VFX, Opticals and Cut List, check a double-clicked shot after a decoder reset. When the decoder reloads at zero after pausing on Out, verify that the last frame is restored. A subsequent play or scrub, including a seek to zero, must take priority. Check the picture and clock again after one second. If a replacement WebKit decoder still has no settled picture 600 ms after metadata arrives, the player may reopen the same version once. The clock should follow the replacement stream, with no jump to an earlier pending seek. Replay the shot and confirm that it stops on its last picture. Include an older upload with B-frames.

Run the frame accuracy suite first with the usual silent ladders. For the second pass, use a separate disposable build with the playback harness enabled. From the repo root generate the numbered ladders in a new temporary directory with `AUDIO_DIR=$(mktemp -d) && python3 e2e/players/fixtures/ladder/make.py "$AUDIO_DIR" --audio`. Serve that output at `/harness/ladder` in the disposable build. Do not overwrite the checked-in fixtures.

From `e2e`, with `E2E_BASE_URL` pointing to that build, run `SHOT_AUDIO=1 pnpm exec playwright test -c playwright.players.config.ts frame-accuracy.spec.ts --grep 'a double-clicked shot plays into its last' --retries=0`. The audio pass checks the master playlist for AAC and allows the raw playback clock to extend by one packet (1,024 samples at 48 kHz, about 21.33 ms). Both passes require the exact final picture and reject a displayed frame from the next shot. Timing checks do not measure sound at the speakers. Keep a separate listening check on real cuts.

## Checking a new cut

In Picture Changes choose the earlier and later imports, then open **Review changes**.
The filters count picture changes that overlap tracker rows. They do not find
sound-only changes outside those ranges. Each transcript uses its own import
offset and frame rate. A dialogue difference is a prompt to listen, since
transcription and line breaks can change. Earlier unresolved notes remain on
the earlier version. Compare in Gang parks the pair without starting playback.

Review marks belong to this account, browser and cut pair. Changed evidence
can reopen an item. Marking an item leaves approvals and tracker data alone.
Check the unavailable list before exporting. The CSV uses exclusive Out frames
and includes only the current filter. Delivery coverage needs exact frames,
matching record bounds and manual or timecode alignment. Check repeated IDs,
speed changes and missing evidence by hand before turnover.

From a tool, **Workspace** opens related views and lists upload activity on
this device and saved transcription and mapping status for the selected video.
In Screenplay, choose a character to narrow the scene menu by scene cast or
spoken lines. Play scene uses the saved range. Open the Script Map disclosure
to check omissions. Missing scenes have no playback target.

In Characters, **Compare appearances** opens six samples at a time. Choose
a timecode to inspect a sample. Browsing does not save a name. In Music,
**Check music** filters the current reel and change selection. Reasons appear
under Title. A listed publisher or license status still needs editorial review.

## Parallel preview after the permanent switch

On the NAS running the permanent root Workspace, use the web-only helper in the preview branch. Run it from the production checkout while the NAS is idle. Fetch the preview ref and extract the helper into a private temporary folder. Leave the production checkout on its update branch.

```bash
git fetch origin refs/heads/codex/preview-workspace:refs/remotes/origin/codex/preview-workspace &&
rev=$(git rev-parse FETCH_HEAD) &&
tmp=$(mktemp -d) &&
git show "$rev:nas-parallel.sh" > "$tmp/preview.sh" &&
bash "$tmp/preview.sh" check "$rev" &&
bash "$tmp/preview.sh" start "$rev"
```

The preflight checks production health, routing and the shared Docker network. A staged web container must serve login and reject anonymous requests before replacing an earlier trial. A failed final check attempts to restore the previous trial. Only the web interface is separate. Account permissions, cookies, project edits, storage, Studio jobs and media are shared. The same users can reach this path. The build uses NAS resources. No additional Studio queue worker runs.

Open the usual HTTPS address with `/workspace-preview/projects` appended. Open a cut, choose **Inspect**, check Scenes and Checks, then try Notes. The checklist is temporary. Export it before leaving. **Exit preview** returns to the corresponding production URL. To disable the trial for everyone, run `bash "$tmp/preview.sh" stop` in the same shell or stop only `freeframe-workspace-trial`. It stays stopped across reboots. Saved project edits persist. Avoid the legacy pre-cutover installer on a permanent installation.
