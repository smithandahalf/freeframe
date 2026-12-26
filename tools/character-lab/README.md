# Character lab

Draft for an isolated FreeFrame workspace. Start with a disposable project and generated media. No server worker, model service or migration is required. This preview uses the normal API and any edits are real.

## Preflight on a Mac

Use macOS 14 or later, Xcode command line tools and Node 22.18 or later. From the repository root on codex/character-lab run

```sh
node --experimental-strip-types tools/character-lab/check.mjs
bash tools/character-lab/smoke.sh
```

The second command makes a two-second white movie and a synthetic job, compiles the helper, runs the network-restricted picture pass and checks an encrypted round trip using the same Web Crypto importer as the app. It checks plumbing only. A failure to apply sandbox-exec stops the scan. Do not bypass this check. Next test with a short, cleared scene with a listener, a cutaway, overlapping speech and a voice off screen. Check screen groups, suggestions and playback against hand-labelled examples before considering longer material.

## Separate preview

On the NAS, once the checks pass, use the existing FreeFrame checkout. This builds only a separate web container. It shares authentication, origin and live project data. Use a trusted HTTPS host, a private browser profile and a test project.

```sh
cd /volume1/docker/freeframe
git fetch origin codex/character-lab &&
git show origin/codex/character-lab:nas-character-lab.sh > /tmp/ff-character-lab.sh &&
bash /tmp/ff-character-lab.sh
```

Use /character-lab on that server. To remove only this web container run `bash /tmp/ff-character-lab.sh remove` in the same checkout.

1. As an editor open a completed transcript in the full Transcript workspace. Click **Characters**. **Screenplay** already works with existing lines and matching Continuity scene headings and descriptions. This assembles a reading view from those records. It does not rewrite a loaded screenplay or invent missing action.
2. Save the timing job locally. It contains IDs and line times in seconds from picture start. It omits dialogue and names. Use a flattened local MOV, MP4 or M4V of the exact same version, including leader and start. Duration and timing checks cannot identify a different movie of similar length.
3. On the Studio, from the branch checkout, run one of the following commands. Output must be a new path. Keep the terminal key separate from the report. Never send the key, logs, reports or footage to a chatbot.

```sh
bash tools/character-lab/scan.sh character-job.json test.mov picture.ffcast
# Optional combined pass after voice setup
FF_PYTHON="$HOME/ffvoices/bin/python" bash tools/character-lab/scan.sh character-job.json test.mov combined.ffcast "$HOME/models/community-1"
```

4. Open the encrypted report and enter the printed key. Inspect several samples per group before assigning a character name. Click to seek, double-click to play. You can give multiple groups the same label. Search by name for appearances including silent shots. **Dialogue** separates conflicting evidence from suggestions. Saving an individual speaker requires confirmation and changes the real transcript. The existing API checks line count. The client also rechecks the line first, but concurrent changes between read and write remain possible. Avoid simultaneous editing.
5. Open Continuity for the same cut in the same tab. **On screen?** shows tentative additions without changing the sheet. A full page load clears the report. Forget report discards the loaded groups and unsaved names. It does not erase downloaded files or undo saved speakers.

## Optional voice setup

Before using any footage, separately obtain a local copy of [Community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) under its terms, including model weights and config.yaml. Use a dedicated Python environment with the audio decoding dependencies for your Mac.

```sh
python3.11 -m venv "$HOME/ffvoices"
"$HOME/ffvoices/bin/python" -m pip install 'pyannote.audio>=4,<5'
```

The optional adapter reads the first audio track in memory. It groups speech by sound and assigns anonymous IDs. No voice enrollment, cross-project matching or cloud inference is included. Model installation requires separate downloads. The scanner requests offline operation and runs the helper and Python under a network-denying macOS profile. Use trusted local packages and weights on non-synced storage. Keep the Mac offline during initial tests and verify network isolation before using sensitive media.

## Limits and privacy

The picture pass compares Apple Vision image features from face crops. Changes of angle or lighting may split a character, and different people may group together. It considers up to 512 reference crops in memory. Mouth movement is a weak clue, especially in a reaction shot. This is not a trained active-speaker classifier. The presence of a face alone never assigns speech. Sampling may miss very short shots. Voice groups may mix characters in a busy soundtrack. No name is auto-applied.

The scan is designed to keep decoded samples and features in memory. Temporary voice timings are stored inside a private temporary directory until cleanup. The AES-GCM report includes group numbers, times, mouth measurements and the job. The key appears in terminal scrollback. Treat both as sensitive. Use only cleared material and keep jobs and reports out of source control, backups and cloud sync. The web app sees decrypted data in memory. This is a trusted-client design, not protection against compromised web code, extensions, crash dumps or system snapshots. Delete local files after testing. No production privacy or accuracy sign-off yet.
