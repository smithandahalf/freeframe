# Studio review in the Characters draft

This is a manual file handoff for a trusted editor. The network worker in INTEGRATION.md is still a proposal. Nothing here schedules jobs or grants the Mac permission to write to the NAS. Use a disposable project with generated video first.

## Report version 2

Export both files from Studio, including job.json. The Groups timing job and old job files do not contain the required origin and revision. Older reports must be regenerated. The helper checks the same origin, project, asset, version, revision and line timings before opening a vault or processing a movie. This pairs the manifests only. It does not authenticate the movie or the sender.

Existing line scene IDs take precedence. For a line fully inside exactly one scene on the same version, the exporter can fill missing context using the linked script heading or scene number. Use matching identifiers in local script dialogue. A gap, overlapping scenes or a line spanning an edit gets no inferred scene.

Expand Evidence details to see voice similarity, runner-up margin, references used, clean speech length, anonymous group numbers and script evidence. No reference vectors are exported. High suggestions are checked against individual cues and the frozen classifier criteria. A silent listener is allowed. Contradictory speech evidence invalidates a high suggestion even if the conflicts array is empty.

For overlapping dialogue, the importer independently measures each line’s longest uninterrupted stretch without any other line, including manually locked lines. The rounded report value is checked against this duration. Decisions use the exact timing. On a shortened stretch the classifier may resolve a moving mouth without a full-line face match. The two observations stay separate. Character comparisons use Unicode normalization and case folding while keeping the original spelling for display.

## Workflow

1. In the full Transcript tool select Characters → Studio. Save job.json and editor.json in a private, non-synced folder with the matching edit.mov. The editor file is plaintext and includes dialogue and character names. Confirm the movie, leader, exact version and timing manually. The report cannot verify the source movie. If you already have a local script, add its dialogue elements as the optional script array in editor.json without changing segments or IDs.
2. Use a Studio checkout containing this draft and the isolated environment described in README.md. Set FF_PYTHON to the local interpreter used for the benchmark. Use a separate test vault directory for this NAS and the same directory for enrollment and analysis. Follow the enrollment instructions in README.md for a generated cast. Do not use production references.
3. From the checkout root, with Node on PATH and the local model already installed, run the following with your private paths.

```sh
lab=tools/character-lab
cut="$HOME/CharacterTest/cut"
vault="$HOME/CharacterTest/vault"
/usr/bin/sandbox-exec -f "$PWD/$lab/offline.sb" "$FF_PYTHON" -IBu \
  "$lab/local_cast.py" "$cut" suggest --store "$vault" \
  --review-out "$cut/result.ffreview"
```

4. Enter the vault passphrase only in the Studio terminal. Keep the printed report key separate. Open result.ffreview in the same trusted HTTPS application and use the report key. Never put the vault passphrase into the browser. The local report includes text, names, timings and evidence. It excludes biometric vectors, raw sound and pictures. Anyone with both the file and the key can read the report. The key does not establish who created the file.
5. Filter by High, Review (medium) or Unknown. Play auditions a single line. A possible name has no one-click acceptance. Type the verified name to correct a suggestion. Even a high match requires confirmation. Dismiss applies only to the current open queue. Leaving Studio clears the queue. After a save the original report will no longer match a fresh session. Export again to resume. No corrections are used for enrollment automatically.
6. Old servers are read-only in Characters. A protected server advertises speaker_review_guard and checks suggestion_revision under a row lock. A stale batch or a foreign origin, version, line or project requires a new export. No bulk approvals, reference editing, automatic model updates, persistent approval log or cross-cut profile IDs are implemented here. Local CLI vaults still use names and project IDs. Do not share a vault across NAS instances.
7. Remove local job files, report and terminal history when finished. Do not upload them to GitHub or share them in chat.

The Groups tab continues to use separate anonymous .ffcast reports. The Dialogue tab shows the browser's group heuristics. Only Studio displays the enrolled classifier's results. Picture evidence is distinct from the assigned speaker.

## Synthetic checks

Run with Node 24 from the repository root.

```sh
node tools/character-lab/check.mjs
node tools/character-lab/check-directory.mjs
node tools/character-lab/check-studio.mjs
python3 tools/character-lab/check_studio_pair.py
# With FF_PYTHON pointing to a Python interpreter with NumPy
node tools/character-lab/check-studio-pipeline.mjs
```

Before real use, run the scanner end to end on a test project, check playback in WebKit and Chromium, check stale and manual-clear conflicts with two editors, verify privacy on the intended machine and run the complete frontend build and server tests.
