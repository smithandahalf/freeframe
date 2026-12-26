# Characters integration proposal for FreeFrame #431

This document describes a future protocol. No worker service, endpoint, pairing,
profile table or preview is installed by this PR. Today the Mac runs local_cast.py
on a trusted cut manifest. The local vault uses names and source coordinates.
FreeFrame imports a separate encrypted group report. That report does not contain
the enrolled suggestions described here.

## Ownership and transport

The NAS owns project membership, role checks, immutable asset versions,
transcript revisions, character IDs and a review log. The Mac owns the local
model, encrypted biometric vault and a private job directory. A profile can
exist on the NAS before it has any Mac examples. Use opaque IDs, never display
names or filename similarity, to join identities. Scope every lookup to the
authenticated NAS instance and project. Reject IDs from another scope.

Pair one Mac to an explicit project allowlist with an expiring, single-use
challenge approved by a project administrator. Pin the NAS certificate and
issue revocable worker credentials. The Mac initiates mutually authenticated
HTTPS on the private LAN and polls a project queue. No public listener, cloud
relay or browser-to-Mac socket is needed. A small transfer process can reach
only that NAS. It stages a read-only local copy or verifies a prepositioned
copy by digest, duration, timebase and immutable version. It passes files by
local handles to a separate, network-denied inference process. The worker
cannot edit transcripts. Never execute client paths, shell commands, model URLs
or caller-supplied model code. Redact text, names, samples and keys from logs.

## Proposed resources and operations

All paths below live under /projects/{projectId}/characters. Check project
access and action-specific permissions for every request, including downloads.
Mutations use an idempotency key and expected revision. Return 409 on stale
revisions. Return 403 for denied actions and avoid exposing foreign object IDs.

| Operation | Request and response |
| --- | --- |
| POST profiles | Editor supplies displayName and optional aliases. Return profileId and revision. Renaming preserves ID. |
| DELETE profiles/{id} | Confirm explicitly. Tombstone immediately, cancel affected jobs and invalidate pending proposals. Queue vault deletion for every paired worker. Show deletion pending until acknowledged. Preserve historical approvals and transcript text. |
| POST profiles/{id}/references | Submit modality, assetId, versionId, startMs, endMs, and editor confirmation. Voice requires a confirmed clean speaker interval. Face requires an independently confirmed subject and frame/track selector. Return pending referenceId and then accepted or rejected with reason. |
| DELETE profiles/{id}/references/{ref} | Disable the example immediately, remove its encrypted vector at the worker and acknowledge the new vault revision. No re-enrollment from historic approvals. |
| POST jobs | Submit assetId, versionId, transcriptRevision, profileRevision, optional scriptRevision, and an approved worker. Return 202 and jobId. Freeze the manifest and reference revision for reproducibility. |
| GET jobs/{id} | Return queued, staging, running, complete, stale, failed or cancelled with progress and a safe error code. DELETE cancels and schedules local cleanup. |
| GET jobs/{id}/results | Return paginated line proposals, presence intervals, model and policy revisions, and source revisions. Never return raw embeddings, images, audio or passphrases. |
| POST jobs/{id}/reviews | Submit lineId, transcriptRevision, decision (confirm, correct, dismiss), explicit target profileId if applicable and a separate opt-in for enrollment. Return the updated revision or conflict. |

The transfer process leases jobs with a short expiry and renews the lease while
running. Bind results to the lease, worker, project, job, media digest, profile
revision and transcript revision. Accept completion once. Discard stale or
cancelled completions. Retry transient transfer failures with the same operation
ID. On disconnect show pending state. Never silently route to a remote model.

## Cut and result shapes

A job includes a verified local media digest, exact rational frame rate,
timeline origin, ordered stable line IDs with half-open millisecond intervals,
text and existing speaker/lock state. Scene IDs, headings, character cues and
dialogue are optional. Convert to seconds relative to movie start for the
current scanner. Preserve source line IDs alongside scanner indices. Validate
bounds, ordering, project, version and revision before processing. Resolve
enrolled names to project profile IDs only when unambiguous. Require explicit
migration of current name-based vaults.

Example proposed result for a listener on screen and a conflicting script cue

```json
{
  "projectId":"p1", "assetId":"a1", "versionId":"v2", "jobId":"j1",
  "transcriptRevision":"r7", "profileRevision":"c3", "lineId":"L42",
  "level":"medium", "suggestedProfileId":null, "possibleProfileId":"c1",
  "review":true, "locked":false, "presence":["c2"], "motion":[],
  "voice":{"profileId":"c1","score":0.68,"gap":0.21,"references":3},
  "script":{"profileId":"c2","scene":true,"neighbors":1},
  "support":["voice"], "conflicts":["script"], "flags":["conflicting evidence"]
}
```

Map local name to suggestedProfileId only at high confidence. Map possible to
possibleProfileId for medium. Low means unknown. Locked lines retain the
existing manual state, including a deliberate clear. Scores are similarities,
not probabilities. Keep anonymous turn groups local to the job. Presence
intervals and mouth activity remain separate from assignments. Multiple lines
may overlap. Never promote a visible listener or a script cue by itself.

## Editor and deletion guarantees

In #431, show proposed and review-only candidates separately from saved cast.
Audition the exact line, inspect supporting and conflicting evidence, then ask
the editor to confirm one change. Re-read under lock, compare the stable line,
version and revision and reject a stale, manually assigned or manually cleared
target. Today's guarded segment PATCH uses expect_count and suggestion_revision
with a line index. It cannot safely apply an old result to a recut. Explicit
changes to an approved speaker belong to a separate manual editing action with
its own confirmation and audit entry. Never batch-accept on analysis completion.

Only after a successful save may an editor opt into a separate example. A
correction replaces the corresponding source example, advances the vault
revision and affects future runs only. Never infer a face enrollment from a
speaker confirmation. A new cut uses the same project vault with a new job,
new timings and independent approvals.

Keep an independent encrypted vault per NAS/project on the Mac. Bind scope and
format as authenticated data, keep unlock material local and purge staged media
and decrypted buffers after success, cancellation or failure. The current
passphrase vault requires interactive unlocking. Unattended key custody needs
a separate security review. Revocation blocks new jobs. An offline Mac cannot
prove deletion until it reconnects. Report outstanding copies, backups and
retention limits honestly. Before integration test cross-project replay,
revocation, concurrent edits, manual clears, retry after disconnect, changed
cuts, deletion while offline and reaction shots with offscreen speech.
