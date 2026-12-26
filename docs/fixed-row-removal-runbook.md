# Fixed-row internal removal evaluation runbook

Status: UNAPPROVED CANDIDATE / evaluation only. This document does not authorize access to a real store, a service stop or start, a migration, a restore that replaces a store, deployment, installation, publication, a tag, a push, or a merge.

The holds are explicit:

- ansible-ctrl must review the exact commit, file hashes, and commands, then rehearse only on a disposable copy.
- Owner approval of the exact method is still required before any real execution.
- Any `systemctl --user pi-roam.service stop/start` and `Restart=always` behavior requires separate explicit owner approval.
- No real-store execution is authorized by this work.

## Candidate scope

The candidate targets only the operator-supplied server SQLite store at `COPY_STORE`, which must be a disposable copy. It does not discover stores. The `--disposable-copy` flag is an operator attestation, not proof that a path is disposable.

Backups are server-store-only SQLite backups. They do not cover a whole Pi data directory, worker-private stores, credential stores, or other runtime state. No whole-Pi backup or restore coverage is claimed.

The candidate requires:

- Exactly one old and one new thing, place, current document, and kind form, with two revisions per document.
- The expected old and new Context settings kinds, active Root places, and `fixed = 1` on both things.
- Exactly the supplied old thing ID, new thing ID, and Root workspace ID, with no additional identities or references in the inventoried tables.
- Equal current threshold pairs and display names. Only the differing field names are reported as differences, and migration refuses them. There is no pair or name override.
- No pending `chord_outbox` writes containing either plugin identity or either supplied thing ID.
- A new, distinct, verified backup that exactly matches the source logical snapshot before migration.

The old document's stored `history` selects the policy. The new survivor thing, place, kind form, document, revisions, threshold pair, and display name must remain exactly equal at the logical row level.

| Old history  | Old document             | Old revisions |
| ------------ | ------------------------ | ------------- |
| `none`       | Delete                   | Delete both   |
| `latest`     | Retire at a new sequence | Delete both   |
| `rewindable` | Retire at a new sequence | Preserve both |

The old thing, Root place, and kind form are deleted in every policy. For `latest` and `rewindable`, `chord_meta.last_seq` advances to the retirement sequence. Unsupported history, unexpected revision forms, unknown required-table columns, and unexpected references stop the candidate.

## Reference and comparison boundaries

The reference inventory is an explicit allowlist, not an all-table or all-column reference claim:

- `pi.things.store:pi.things.things`, `pi.things.store:pi.things.places`, and `pi.things.store:pi.things.kind-forms`, including kind-form ticks.
- `chord_tables`, `chord_documents`, `chord_revisions`, and relevant `chord_outbox.writes` payloads.
- `pi.things.store:pi.things.roles` when present. Any supplied identity or thing ID there stops the candidate.
- `pi.plugin-state.store:pi.plugin-state.source-records` when present. At most one old and one new plugin-source row are allowed, with no mixed identities or supplied thing IDs. These rows are preserved.

Required core tables have exact reviewed column sets and chord schema version 4. Other tables are not reference-scanned. Backup correspondence and rollback verification do compare the complete logical SQLite snapshot, including schema objects and every user-table row, so unrelated rows must remain unchanged. Those full-snapshot comparisons are not represented as a full reference inventory.

Postflight proves the old thing, place, and kind form are absent and the old document and revisions match the selected history policy. It does not claim that old identities are absent from preserved plugin-state rows, retired history, excluded tables, or excluded columns.

## Operator placeholders

Use a separate operator shell. Replace every placeholder with an operator-supplied value. Keep all paths distinct. `BACKUP_FILE` and `RESTORED_COPY` must not exist before their respective commands.

```bash
SCRIPT=docs/evaluate-fixed-row-removal.ts
COPY_STORE=OPERATOR_SUPPLIED_DISPOSABLE_COPY.sqlite
BACKUP_FILE=OPERATOR_SUPPLIED_NEW_BACKUP.sqlite
RESTORED_COPY=OPERATOR_SUPPLIED_NEW_RESTORED_COPY.sqlite
OLD_THING_ID=OPERATOR_SUPPLIED_OLD_THING_UUID
NEW_THING_ID=OPERATOR_SUPPLIED_NEW_THING_UUID
ROOT_WORKSPACE_ID=OPERATOR_SUPPLIED_ROOT_WORKSPACE_ID
```

Run each command separately and stop on any error or unexpected report. The commands print status and reviewed metadata, not store rows.

## Disposable-copy rehearsal

### 1. Read-only preflight

```bash
node "$SCRIPT" preflight \
  --store "$COPY_STORE" \
  --old-thing "$OLD_THING_ID" \
  --new-thing "$NEW_THING_ID" \
  --root-workspace "$ROOT_WORKSPACE_ID" \
  --disposable-copy
```

Require `migrationAllowed: true`, empty `differences`, both rows fixed, two revisions per row, and the expected inventory. If `differences` contains `name` or `pair`, stop. Owner choices and any public configure or rename step are separate later approvals.

### 2. Create the server-store-only backup

```bash
node "$SCRIPT" backup \
  --store "$COPY_STORE" \
  --backup "$BACKUP_FILE" \
  --old-thing "$OLD_THING_ID" \
  --new-thing "$NEW_THING_ID" \
  --root-workspace "$ROOT_WORKSPACE_ID" \
  --disposable-copy
```

The source is opened read-only. The destination must be new and distinct. The command verifies the new backup against the source logical snapshot.

### 3. Verify the backup and the exact pair

```bash
node "$SCRIPT" verify-backup \
  --store "$COPY_STORE" \
  --backup "$BACKUP_FILE" \
  --old-thing "$OLD_THING_ID" \
  --new-thing "$NEW_THING_ID" \
  --root-workspace "$ROOT_WORKSPACE_ID" \
  --disposable-copy

node "$SCRIPT" verify-backup-pair \
  --store "$COPY_STORE" \
  --backup "$BACKUP_FILE" \
  --old-thing "$OLD_THING_ID" \
  --new-thing "$NEW_THING_ID" \
  --root-workspace "$ROOT_WORKSPACE_ID" \
  --disposable-copy
```

Both commands require the explicit store path and identities. The first verifies the backup's preflight, integrity, and foreign keys. The second also verifies the source and exact source/backup logical correspondence. Do not migrate a missing, stale, unrelated, or mismatched backup.

### 4. Migrate only the disposable copy

```bash
node "$SCRIPT" migrate \
  --store "$COPY_STORE" \
  --backup "$BACKUP_FILE" \
  --old-thing "$OLD_THING_ID" \
  --new-thing "$NEW_THING_ID" \
  --root-workspace "$ROOT_WORKSPACE_ID" \
  --disposable-copy
```

Migration reverifies the pair before opening the copy for writes. It repeats preflight and correspondence checks inside one `BEGIN IMMEDIATE` transaction, applies only the documented policy, and compares the complete after-snapshot with the expected snapshot. It runs `integrity_check` and `foreign_key_check` before `COMMIT` and rolls back on every error.

Do not retry automatically. A rerun after success must refuse safely. Any error requires review of the copy and verified backup before another decision.

### 5. Read-only postflight

```bash
node "$SCRIPT" postflight \
  --store "$COPY_STORE" \
  --backup "$BACKUP_FILE" \
  --old-thing "$OLD_THING_ID" \
  --new-thing "$NEW_THING_ID" \
  --root-workspace "$ROOT_WORKSPACE_ID" \
  --disposable-copy
```

Postflight uses the original backup to prove the survivor and unrelated rows are unchanged, the old rows match the history policy, no relevant outbox row appeared, and integrity and foreign keys pass. It does not repair a mismatch.

### 6. Prove restoration on another disposable copy

```bash
node "$SCRIPT" restore \
  --store "$COPY_STORE" \
  --backup "$BACKUP_FILE" \
  --restored "$RESTORED_COPY" \
  --old-thing "$OLD_THING_ID" \
  --new-thing "$NEW_THING_ID" \
  --root-workspace "$ROOT_WORKSPACE_ID" \
  --disposable-copy

node "$SCRIPT" preflight \
  --store "$RESTORED_COPY" \
  --old-thing "$OLD_THING_ID" \
  --new-thing "$NEW_THING_ID" \
  --root-workspace "$ROOT_WORKSPACE_ID" \
  --disposable-copy
```

`restore` opens the store and backup read-only, creates a new distinct restored copy from the backup, and verifies its preflight, integrity, foreign keys, and exact backup correspondence. It does not replace, rename, quarantine, or delete any store. Replacing a store, handling SQLite sidecars, or restoring runtime state requires a separate explicitly approved procedure.

## Evidence boundary

The committed tests use synthetic UUIDs and temporary SQLite fixtures. The public `kindServer` check is synthetic evidence that the current plugin does not reseed a removed old kind through the public harness. It is not evidence of fixed-row internal SQL behavior or of a deployed runtime.

Main must record the exact-revision container results separately. ansible-ctrl must independently review and rehearse the exact artifacts. No synthetic result, rehearsal, or review recorded here approves real execution.
