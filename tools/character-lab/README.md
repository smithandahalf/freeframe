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

4. Open the encrypted report and enter the printed key. Inspect several samples per group before assigning a character name. Click to seek, double-click to play. You can give multiple groups the same label. Search by name for appearances including silent shots. **Dialogue** separates conflicting evidence from suggestions. Saving an individual speaker requires confirmation and changes the real transcript. The client rechecks the line and sends a revision for an explicit save. The matching branch API refreshes the transcript under a row lock and rejects stale, manually confirmed or manually cleared lines. Keep client and API versions together for this guard.
5. Open Continuity for the same cut in the same tab. **On screen?** shows tentative additions without changing the sheet. A full page load clears the report. Forget report discards the loaded groups and unsaved names. It does not erase downloaded files or undo saved speakers.

## Optional voice setup

Before using any footage, separately obtain a local copy of [Community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) under its terms, including model weights and config.yaml. Use a dedicated Python environment with the audio decoding dependencies for your Mac.

```sh
python3.11 -m venv "$HOME/ffvoices"
"$HOME/ffvoices/bin/python" -m pip install 'pyannote.audio>=4,<5'
```

The optional adapter reads the first audio track in memory. It groups speech by sound and assigns anonymous IDs. No voice enrollment, cross-project matching or cloud inference is included. Model installation requires separate downloads. The scanner requests offline operation and runs the helper and Python under a network-denying macOS profile. Use trusted local packages and weights on non-synced storage. Keep the Mac offline during initial tests and verify network isolation before using sensitive media.

## Limits and privacy

The picture pass compares Apple Vision image features from face crops. Changes of angle or lighting may split a character, and different people may group together. The scanner aligns 224-pixel square crops by eye position and falls back to a centered crop when eye landmarks are unreliable. It keeps up to eight distinct feature prints per group within a shared 512-reference limit. New identities take priority over secondary views. Recent matches also use box overlap and the previous feature print for up to 300 ms. A coarse 64 × 36 pixel comparison on each decoded frame clears this short-term evidence on abrupt changes. It can miss subtle edits or reset on flashes. Assignment is one-to-one within a frame. No reference images, feature prints or tracking coordinates are written to reports. Mouth movement is a weak clue, especially in a reaction shot. This is not a trained active-speaker classifier. The presence of a face alone never assigns speech. Sampling may miss very short shots. Voice groups may mix characters in a busy soundtrack. No name is auto-applied.

The scan is designed to keep decoded samples and features in memory. Temporary voice timings are stored inside a private temporary directory until cleanup. The AES-GCM report includes group numbers, times, mouth measurements and the job. The key appears in terminal scrollback. Treat both as sensitive. Use only cleared material and keep jobs and reports out of source control, backups and cloud sync. The web app sees decrypted data in memory. This is a trusted-client design, not protection against compromised web code, extensions, crash dumps or system snapshots. Delete local files after testing. No production privacy or accuracy sign-off yet.

## Generated benchmark on macOS

From the repository root with Python 3.12, FFmpeg with libx264, Node and Swift available, run

```sh
python3.12 -I tools/character-lab/benchmark.py
```

The benchmark checks that the same sandbox profile used by scan.sh denies TCP and UDP loopback connections. It builds once and generates a 30-second 1080p24 H.264 motion pattern with a 440 Hz stereo tone at 48 kHz. It checks the 16 kHz mono output duration within 5 ms and counts rising zero crossings. Sparse and dense jobs cover the first second and the full clip respectively. The combined pass supplies 30 synthetic turns directly to Swift. The app importer checks the encrypted reports locally. Temporary files are removed on exit.

Each median covers three fresh scanner processes including sandbox startup, excluding compilation, fixture generation and report verification. Peak RSS is the largest scanner process reading from macOS time -l. The pattern has no faces. These measurements exclude face grouping and speaker inference and cannot establish accuracy or predict performance on a real cut.

## Generated cast test

Use a Python environment with NumPy and Pillow and the prerequisites above. From the repository root run the whole benchmark under the offline profile. Supply a new local MP4 filename to retain the generated clip, or omit the argument for temporary output.

```sh
/usr/bin/sandbox-exec -f "$PWD/tools/character-lab/offline.sb" \
  python3.12 -IB tools/character-lab/face_benchmark.py /tmp/generated-cast.mp4
```

The 24-second silent fixture uses three procedural heads, 12 two-second shots, a blank cutaway, reversed screen positions, varying scale, and independent jaw and lip movement. Each shot is a timing span, so Vision samples every third frame at 24 fps. The 192 sampled frames contain 320 expected faces. These are repeated frontal illustrations with controlled movement. They do not test real cast diversity, pose changes, occlusion or speech accuracy.

Only the scoring build defines CHARACTER_LAB_FIXTURE. It pipes hit centers into the benchmark for one-to-one matching within disjoint head regions. The normal scanner never emits those coordinates. The score counts accepted face hits after filtering and grouping. Cluster accuracy uses the best one-to-one assignment of anonymous groups to actors. Pair counts measure splits and merges among matched hits. For movement, the app's indexReport flags are compared with the animated cast per shot using each actor's most frequent detected group in that shot.

Three separately launched normal scanner runs measure wall time including decode, Vision, grouping and encryption. Compilation, rendering and Web Crypto validation are excluded. Compare time/group membership, mouth values and motion sets with the scoring pass to check repeatability.

### Stress comparison

With the same prerequisites and Xcode command line tools, run

```sh
/usr/bin/sandbox-exec -f "$PWD/tools/character-lab/offline.sb" \
  python3.12 -IB tools/character-lab/face_benchmark.py --compare
```

Append a new local filename ending in .mp4 to retain the stress movie. Both movies are generated from scratch. The comparison reuses the same scanner builds and checks the baseline once and stress three times with position output. The separate performance runs use three normal launches per clip. The last scoring run supplies the reference for the repeatability check. Group numbers are arbitrary, so changes in raw group IDs alone need not indicate a change in identity accuracy.

The 24-second stress movie uses a depth-buffered relief surface with detailed brows, irises, skin texture, hair and stubble. The same synthetic actors appear in six consecutive four-second sections with 56 expected face samples each.

| Seconds | Condition |
| --- | --- |
| 0–4 | Frontal control with the new renderer |
| 4–8 | Yaw up to about 53 degrees in either direction |
| 8–12 | Moving key light, exposure and color changes |
| 12–16 | Moving 76-pixel foreground bar across facial features |
| 16–20 | Cuts every 6 or 9 frames with reversed positions |
| 20–24 | All four stressors together |

Each section has the same per-actor sample totals. Scores use one global assignment of clusters to actors for the whole movie. A detected face in a different cluster counts as a grouping error even if it belongs to a pure fragment of that actor. Pair precision measures false merges and pair recall measures fragmentation. The conditions share the scanner's growing reference bank, so section results describe this edit in order. The fast sections use one timing span per shot, leaving only two or three samples per span. The app requires three adjacent differences, hence at least four samples, for a motion cue. These illustrated relief faces do not reproduce the full geometry or texture of a real head.


### Partially visible faces

For each aligned view, a 6 × 6 grid of average colors provides local comparisons. The scanner discards the 11 most different tiles and only gives a match extra weight if two separate reference views also pass a Vision similarity check. The grid remains in memory and is never exported. After a gap or a cut, a short track can resume at the normal threshold only when the whole crop and visible tiles closely match the same reference. Otherwise the scanner requires a tighter whole-face match.

After scanning, the helper checks smaller groups against larger ones. Two distinct views of a fragment must support a clear match. It rejects joins between groups seen together, including conflicts inherited from previous joins. Newly attached views cannot justify another join. This can leave fragments separate when evidence is scarce. A mistaken join can still occur between people who never appear together.

### Short fragments

The scanner also records possible continuations between consecutive samples less than 200 ms apart. A candidate needs similar appearance and bounding boxes with intersection over union above 0.5. It rejects competing matches in either direction and clears continuity at detected cuts. Only anonymous group IDs are retained for these links.

After comparing reference views, a second pass considers remaining groups with fewer than eight observations. All their continuation links must agree on one target. Two short fragments must choose each other. The pass checks simultaneous appearances again and uses a fixed copy of the first-pass assignments so a chain of weak links cannot join identities. Missed edits, similar faces and heavy obstructions can still cause errors.

### Tracking regression checks

Run the generated cast command with `--cuts` to exercise alternating centered close-ups followed by two-person position swaps. It requires three distinct identities, no mixed or split groups, at least 95% detection recall and no unmatched detections. The `--compare` check uses the local short-fragment checkpoint `4815af3a` as its reference. It requires at least 325 stress detections, 52 combined-stress detections, no extras, no mixed groups and no false pairs. It must retain at least 49 correctly grouped occluded detections, retain at least 42 correctly grouped combined-stress detections and 315 overall, recover at least 17,548 same-actor pairs and use at most seven groups. All cases reject assigning the same identity to two faces at the same instant. A false pair is two hits from different actors given the same group. A mixed group contains hits from more than one actor. These are regression thresholds for the synthetic clips, not accuracy estimates for other footage. Keep the fixture instrumentation disabled for normal use.

### Local comparison with the occlusion checkpoint

These results use the 24-second synthetic fixtures on Apple silicon. Each median covers three normal launches and excludes compilation and rendering. The timing ranges overlap, so small differences may reflect run-to-run variation.

| Measure | Checkpoint `07b3c270` | Short fragment reconciliation |
|---|---:|---:|
| Baseline correct / detected | 317/317 | 317/317 |
| Stress correct / detected | 300/325 | 315/325 |
| Combined section correct / detected | 27/52 | 42/52 |
| Partial occlusion correct / detected | 49/49 | 49/49 |
| Stress groups for three actors | 16 | 7 |
| Correct same-actor pairs / possible | 16,108/18,631 | 17,548/18,631 |
| False pairs and mixed groups | 0 and 0 | 0 and 0 |
| Baseline median and peak RSS | 4.285 s, 66.5 MiB | 3.996 s, 68.9 MiB |
| Stress median and peak RSS | 4.038 s, 71.9 MiB | 4.170 s, 72.1 MiB |

Of 336 expected stress detections, both builds found 325 with no extras. All ten detections outside the three primary groups in the revised build came from one actor in the combined section. These clips were also used for tuning. The results cannot establish accuracy or rule out false merges on other material.

## Local dialogue benchmark

Use the dedicated Python environment with NumPy, SciPy, Pillow and pyannote.audio. The following commands run from the repository root. Set FF_PYTHON to the absolute path of the environment's interpreter. The whole process must run under the network-denying profile. Use a new output directory on local, non-synced storage.

```sh
lab=tools/character-lab
offline_lab() { local entry="$1"; shift; /usr/bin/sandbox-exec -f "$PWD/$lab/offline.sb" "$FF_PYTHON" -IBu "$lab/$entry" "$@"; }
offline_lab av_fixture.py /tmp/station-lab
offline_lab av_benchmark.py /tmp/station-lab --voice-only
offline_lab av_benchmark.py /tmp/station-lab --voice-only --model "$HOME/models/community-1"
offline_lab av_benchmark.py /tmp/station-lab --voice-only --model "$HOME/models/community-1" --device mps
```

Install the built-in macOS voices Samantha, Daniel and Moira locally before running. The generator uses say to synthesize original dialogue. Music and effects are procedural. The 72-second edit includes six solo calibration slates followed by 19 dialogue lines, reaction shots, offscreen speech, interruption, overlap, ADR, voiceover, J-cuts and L-cuts. The movie and reference annotations stay in the requested directory. Speech synthesis can vary across macOS releases.

### Community-1 access and devices

Review and accept the [model repository conditions](https://huggingface.co/pyannote/speaker-diarization-community-1) yourself. For the separate online setup step only, use the environment's `hf auth login` and `hf download pyannote/speaker-diarization-community-1 --local-dir "$HOME/models/community-1"`. Never put a token in a command, script, benchmark or report. Use a local directory with complete weights. Model access is not required for the acoustic reference test. The real scanner never substitutes that reference for Community-1.

CPU is the default. Set FF_VOICE_DEVICE=mps for an explicit Apple GPU test with scan.sh. The benchmark uses --device mps. An unavailable backend or unsupported operator fails the run. Check the metrics as well as speed before choosing a device. No remote inference or implicit model download is used.

### Voice metrics

The default test uses a fixture-only acoustic classifier trained on the six calibration examples. It finds speech regions and identifies one dominant voice per region using spectral and pitch features. It cannot recover two simultaneous speakers. Community-1 normally runs without a supplied speaker count and receives only decoded 16 kHz mono PCM. These methods measure speaker activity and identity, not separated audio stems.

The first 18 seconds establish group labels and are excluded from scoring. Reference speech is the trimmed duration of each generated utterance, including internal pauses. The scorer counts overlap on a 10 ms grid with zero collar. Diarization error rate (DER) adds missed, extra and confused speaker time and divides by reference speaker time using the best anonymous permutation on evaluation audio. Identity recall instead freezes the mapping learned from the slates. The separate `check_audio.py` checks these metrics, including a deliberate label swap.

## Dialogue evidence

A face in the frame contributes only to character presence. A labeled moving mouth can supply weak speech evidence. A labeled voice can stand alone off screen. Concurrent dialogue spans or multiple active voices or mouths trigger review. Conflicting names suppress suggestions. Manual names and manual clears stay locked. No analysis writes a speaker.

In Dialogue, optionally choose a local screenplay JSON with FreeFrame character and dialogue elements, or an array of objects such as `[{"speaker":"Alex","text":"We should leave before sunrise."}]`. The tab compares normalized text without uploading the file. Short or repeated lines do not supply a name. The existing transcript may itself derive from a script, so the two contextual cues alone cannot produce high confidence.

High means a labeled voice with agreeing mouth motion or contextual evidence. Medium means voice alone or corroborated motion. Low means motion or unique script dialogue alone, and requires review. These categories describe evidence, not calibrated probabilities. The separate evidence list shows group numbers and conflicting names. Verify ADR, reaction shots and dialogue across edits by listening before approving any line.

### End-to-end evaluation

After generating the fixture, use the same offline_lab function and choose new paths for optional local result files.

```sh
offline_lab check_audio.py
offline_lab check_mps.py
offline_lab av_benchmark.py /tmp/station-lab --results /tmp/station-reference.json
offline_lab av_benchmark.py /tmp/station-lab --model "$HOME/models/community-1" --results /tmp/station-cpu.json
offline_lab av_benchmark.py /tmp/station-lab --model "$HOME/models/community-1" --device mps --results /tmp/station-mps.json
```

The scorer invokes the native decoder, passes local turn timings into the same Swift combined scanner as scan.sh, unlocks reports using the client importer and calls the actual Dialogue suggestion function. No browser or server is required. The six slates provide label examples. Evaluation identities are withheld from suggestion code. Voice and picture controls receive line times only, with the other modality disabled. The AV control uses both modalities. The combined run also receives script dialogue and provisional transcript assignments, including two deliberate conflicts.

An incorrect proposed name counts as false, and withholding a name counts as missed even for appropriate review decisions. Low-confidence names count as proposals. Accuracy divides correct names by all 19 held-out lines. The optional JSON includes per-line evidence, decisions and reference identities from this generated fixture. Keep it outside the checkout. Do not point these scripts at real footage.

The timing estimate sums sequential stage durations per run and takes the median, including child startup, decoding, inference when enabled, report encryption/import and assignment. It excludes compilation, rendering, hand labeling and review. Peak RSS is the highest child process reading, excluding the Python coordinator and system-wide GPU use. Two-hour estimates linearly scale 72 seconds and cannot predict long-form memory or clustering costs. The adapter currently buffers the entire PCM stream.

The untrained PyanNet test measures CPU and Metal kernel compatibility with synthetic noise. It uses native PyTorch CPU recurrent kernels on ARM Macs because the default oneDNN backend failed locally. It does not measure Community-1 speed or speaker accuracy.

## Community-1 measurements on the Station fixture

The offline runs used model revision `3533c8cf8e369892e6b79ff1bf80f7b0286a54ee`, pyannote.audio 4.2.0 and Torch 2.16.0. Each benchmark checked TCP and UDP denial before processing. The benchmark requires both segmentation and embedding parameters on the requested device, disables automatic MPS fallback and synchronizes Metal for timing. Clustering and preprocessing can still use the CPU. The scanner default is unchanged.

Three fresh processes per device analyzed the same 72-second movie. The loaded pipeline time excludes Python startup and model loading. Voice-only time includes those costs, PCM decoding and the suggestion stage. Combined time includes picture scanning, encryption, import and scoring. Peak RSS does not measure all GPU allocations. The feature-length projection multiplies the short-run median by 100, including startup. It is not a two-hour memory or throughput test.

| Measurement | CPU | Metal |
|---|---:|---:|
| Loaded pipeline median | 8.043 s | 1.068 s |
| Voice-only median | 10.981 s | 3.771 s |
| Picture-only median | 5.629 s | 5.674 s |
| Combined median | 16.243 s | 8.876 s |
| Combined speed | 4.43× | 8.11× |
| Peak child RSS, combined | 8,547 MiB | 878 MiB |
| Linear combined projection for two hours | 27.1 min | 14.8 min |

Automatic counting produced two clusters for three voices on both devices. The slate mapping assigned the same voice group to A and C. On the held-out edit, 27.88 reference speaker-seconds yielded 0.17 s missed, 1.86 s false alarm and 8.40 s confusion. DER was 37.41%, fixed-label speaker-time recall was 57.96%, and both voices were correctly identified in 41.98% of the 1.62 overlapping seconds. The saved CPU and Metal decisions agreed line by line.

| Evidence | Correct / 19 | False | Withheld | Accuracy |
|---|---:|---:|---:|---:|
| Voice | 9 | 6 | 4 | 47.4% |
| Picture | 10 | 1 | 8 | 52.6% |
| Voice and picture | 9 | 3 | 7 | 47.4% |
| All evidence | 8 | 0 | 11 | 42.1% |

Full evidence prevented false proposals on this edit at the cost of lower coverage. This is a short synthetic test. Do not generalize zero false proposals to real footage.

For a separate diagnostic, add `--known-count` to the Metal benchmark command and select a new results path. This supplies the number of distinct actors on the calibration slates. With three speakers supplied, DER improved to 34.68% but fixed-label recall fell to 30.67%, and neither overlap recovered both identities. The full rules yielded nine correct, zero false and ten withheld in a median 9.162 s. DER optimizes group labels across the evaluation window, while fixed-label recall measures how well calibration names carry over. The diagnostic does not change normal scanning.
