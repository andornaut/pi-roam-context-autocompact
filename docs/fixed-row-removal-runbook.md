# Fixed-row internal removal evaluation runbook

Status: UNAPPROVED CANDIDATE / evaluation only. This document does not authorize access to a real store, a service stop or start, a migration, a restore that replaces a store, deployment, installation, publication, a tag, a push, or a merge.

The owner scope answer is: "Revise only the disposable-copy, none-history candidate and keep every execution hold (recommended)".

The holds are explicit:

- ansible-ctrl must review the exact commit, file hashes, and commands, then rehearse only on a disposable copy. Official rehearsal remains pending.
- Owner approval of the exact method is still required before any real execution.
- Any `systemctl --user pi-roam.service stop/start` and `Restart=always` behavior requires separate explicit owner approval.
- No real-store execution is authorized by this work.
- ansible-ctrl's patched diagnostic run is not official artifact evidence. Only the exact reviewed artifacts and an official disposable-copy rehearsal can supply that evidence.

## Candidate scope

The candidate targets only the operator-supplied server SQLite store at `COPY_STORE`, which must be a disposable copy. It does not discover stores. The `--disposable-copy` flag is a mandatory operator attestation, not proof that a path is disposable. There is no live-store mode.

The candidate requires:

- Exactly one old and one new thing, place, current document, and kind form, with exactly one revision per settings document. That revision must have kind `base` and is the current pair source.
- A positive safe integer `document.revision` for each document, with the current base version equal to `document.version`. The evaluator does not hard-code revision 2 or 3. The synthetic real-shape fixture uses old revision 3 and new revision 2.
- Only `history = "none"`. `latest`, `rewindable`, and unknown history values are refused. Zero, multiple, and non-base revisions are refused.
- The expected old and new Context settings kinds, active Root places, empty `NO_VIEW` values, and `fixed = 1` on both things.
- Exactly the supplied old thing ID, new thing ID, and Root workspace ID, each in canonical UUID syntax, with no additional identities or references in the inventoried columns. Wildcard-like identity text is refused before any store read.
- Equal current threshold pairs and display names. Only the differing field names are reported as differences, and migration refuses them. There is no pair or name override.
- No pending `chord_outbox` writes containing either plugin identity or either supplied thing ID.
- A new, distinct backup that matches the reviewed logical snapshot before migration.

For `none` history, migration deletes the old document and its one base revision, then deletes the old thing, Root place, and kind form with exact targeted predicates. It does not advance `chord_meta.last_seq` and does not allocate a retirement sequence. The reviewed new survivor thing, place, kind form, document, base revision, threshold pair, and display name must remain exactly equal. `chord_meta` remains in the reviewed snapshot for backup correspondence even though it is not mutated.

Any trigger on `chord_documents`, `chord_revisions`, the things table, the places table, or the kind-forms table is refused because its side effects would be outside the reviewed comparison. These are all the tables the candidate mutates.

## Source-checked compatibility limits

The fixtures and checks follow the local Pi Roam source:

- A making hook that returns no view stores `NO_VIEW`, the empty string. A nonempty view is outside this candidate.
- `RecordedTicks` has exactly `version`, `ticks`, `override`, and `placeAtLeast`. It does not contain a plugin identity. Tick reaches are validated in their normalized people and agents forms.
- Context thing-value documents use `{ "value": ... }` revision content and have null `meta` and `host`. Document fingerprints are 16 hexadecimal characters. Thing-value updates checkpoint to a new base, keeping one current base rather than requiring two revisions.
- Physical columns follow Chord's generator, including each JSON column's `$v` column and the table row's `$v` column.
- Plugin-state `source` is a repository key, not a dotted plugin name. Old and new plugin identities are classified only from actual `boundary` entries shaped as `{ "plugin": ..., "version": ... }`; source text is reported but does not establish plugin identity.

The old and new revision numbers are read from the reviewed documents and validated as positive safe integers. They are not compatibility constants. A real row with zero, two, or a non-base revision is outside this candidate and is refused.

## Reference and reviewed-comparison boundaries

The reference inventory and the reviewed logical snapshot use explicit table and column allowlists:

- Targeted old and new rows are read from `pi.things.store:pi.things.things`, `pi.things.store:pi.things.places`, and `pi.things.store:pi.things.kind-forms` using their reviewed physical columns.
- Documents and revision content are read only for the exact old and new Context value addresses: `owner`, `namespace`, `kind`, and `key` must all match the expected value name, `chord` namespace, and supplied thing ID. Revision selection also restricts document IDs through that address predicate. A separate identity-only collision scan refuses same-key rows with another owner or address. Unrelated document rows, metadata, and revision content are not selected.
- Reference matches use normalized identity keys and return identity columns only. Things use `thing`, `kind`, `madeByKey`, and `view`; documents use `owner`, `namespace`, `kind`, and `key`; roles use `at`, `partyKey`, `sourceKey`, and `byKey`. Role JSON payloads are not scanned.
- Targeted document `meta` and `host` are read only to require their actual null shape, using the full address restriction above. `chord_tables` uses a restricted `name` or `definition` match and returns only `name`. Plugin-state plugin-identity matching uses `boundary` only and returns `source` solely for reporting; candidate rows have their boundary entries parsed for `{ plugin, version }` identity classification. Thing-ID checks inspect both `source` and `boundary` references. Requests, paths, and other payload columns are not scanned.
- Relevant outbox detection runs a SQL `LIKE` restriction on the allowlisted `writes` column and returns only `seq`. Outbox payloads are not returned or compared.
- Reviewed schema objects are limited to the named tables and their indexes or triggers. Triggers on every mutated table are refused. Chord schema and `chord_meta` rows are compared for reviewed correspondence. No aggregate sequence maxima are read for allocation and no retirement sequence is allocated.

Unrelated tables and columns are not compared. Plugin-state comparison covers only relevant source identifiers, not complete rows. The reviewed logical snapshot is not a complete store snapshot and does not prove unrelated-row preservation. The targeted reference allowlist is not the required whole-store reference inventory. Before any real execution, ansible-ctrl must separately classify every old and new reference in excluded tables and columns, and the owner must explicitly accept each reference that remains.

ansible-ctrl reported textual old and new references in Markdown revisions and plugin-state, control, sessions, workspaces, and requests records. Those references may remain and must not be deleted implicitly. They require whole-store classification and explicit owner acceptance before any real execution. The candidate does not classify or remove them.

A server-store backup alone is not enough. The backup command copies only the server SQLite store, and its correspondence check covers only the reviewed logical snapshot. Reviewed correspondence remains narrower than whole-store correspondence. This is not whole-store correspondence proof and not a whole-Pi backup. Whole-store or whole-Pi backup and rollback proof remains a separate owner prerequisite before any real execution. Database-wide `integrity_check` and `foreign_key_check` remain required, but they do not expand the reviewed comparison.

Postflight proves the reviewed survivor rows are unchanged and the old document, its one base, and the other targeted old rows are absent. It does not prove unrelated-row preservation or that old identities are absent from excluded tables, columns, plugin-state payloads, or other records.

## Operator placeholders

Use a separate operator shell. Replace every placeholder with an operator-supplied value. Keep all paths distinct. `BACKUP_FILE` and `RESTORED_COPY` must not exist before their respective commands.

```bash
SCRIPT=docs/evaluate-fixed-row-removal.ts
COPY_STORE=OPERATOR_SUPPLIED_DISPOSABLE_COPY.sqlite
BACKUP_FILE=OPERATOR_SUPPLIED_NEW_BACKUP.sqlite
RESTORED_COPY=OPERATOR_SUPPLIED_NEW_RESTORED_COPY.sqlite
OLD_THING_ID=OPERATOR_SUPPLIED_OLD_THING_UUID
NEW_THING_ID=OPERATOR_SUPPLIED_NEW_THING_UUID
ROOT_WORKSPACE_ID=OPERATOR_SUPPLIED_ROOT_WORKSPACE_UUID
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

Require `migrationAllowed: true`, empty `differences`, both rows fixed, `history: "none"`, one base revision per row, positive document revisions, and the expected reviewed inventory. If `differences` contains `name` or `pair`, stop. Owner choices and any public configure or rename step are separate later approvals.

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

The source is opened read-only. The destination must be new and distinct. The command compares the new backup only against the reviewed logical snapshot. Separate whole-store backup verification remains an owner prerequisite; this backup is not sufficient by itself.

### 3. Verify the backup and the reviewed pair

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

Both commands require the explicit store path and identities. The first verifies the backup's preflight, integrity, and foreign keys. The second also verifies the source and exact reviewed source/backup correspondence. Do not migrate a missing, stale, unrelated, or reviewed-mismatched backup. These checks do not replace separate whole-store verification.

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

Migration reverifies the reviewed pair before opening the copy for writes. It repeats preflight, trigger refusal, and reviewed correspondence checks inside one `BEGIN IMMEDIATE` transaction. The source/backup equality comparison includes `document.revision` and the complete reviewed snapshot.

The migration deletes exactly one reviewed old base revision. It deletes the old document with `WHERE id = ? AND revision = ? AND retired_at IS NULL`, using the actual reviewed old revision as the second parameter. The revision predicate is mandatory. The old thing, place, and kind-form deletes remain exact and targeted. No `chord_meta` update or retirement-sequence allocation occurs.

Migration compares the reviewed after-snapshot with the expected one-base deleted-document snapshot, runs `integrity_check` and `foreign_key_check` before `COMMIT`, and rolls back on every error. Rollback verification covers the reviewed logical snapshot only. Whole-store rollback proof remains a separate owner prerequisite. Do not retry automatically. A rerun after success must refuse safely.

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

Postflight uses the original backup to prove the reviewed survivor rows are unchanged, the old document and its one base are deleted, the other targeted old rows are absent, no relevant outbox row appeared, and integrity and foreign keys pass. It does not repair a mismatch, prove unrelated-row preservation, or provide Chord commit or outbox replication evidence.

### 6. Prove reviewed restoration on another disposable copy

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

`restore` opens the store and backup read-only, creates a new distinct restored copy from the backup, and verifies its preflight, integrity, foreign keys, and reviewed backup correspondence. It does not replace, rename, quarantine, or delete any store. It is not whole-store restore proof. Replacing a store, handling SQLite sidecars, or restoring runtime state requires a separate explicitly approved procedure.

## Evidence boundary

The committed tests use synthetic UUIDs, numeric document IDs, and temporary SQLite fixtures. The real-shape fixture has old revision 3, new revision 2, and one base per document. Refusal cases cover zero and two revisions, non-base revisions, `latest`, and `rewindable`. A synthetic foreign-key restriction fails the late targeted kind-form delete after earlier deletes, and test-only full snapshots verify complete rollback only on those synthetic fixtures. No triggers are used for that rollback proof.

Authorizer and SQL-shape regressions deny an unrelated sentinel read and check targeted document, revision, plugin-state, and outbox queries, including same-key different-owner collisions. The evaluator itself uses reviewed logical snapshots, not test-only full snapshots.

The public `kindServer` check is synthetic non-fixed evidence that the current plugin does not reseed a removed old kind through public removal. It is not fixed-row SQL evidence or deployed proof.

Main separately verified deployed-source evidence at revision `01926a4585b981fc0da5bb95ec07d9903a7803a3`: `plugin.ts` declares only `andornaut.context-autocompact`, runtime files register no old kind, and the loaded plugin list contains only the new plugin. A working-tree test alone does not prove that deployed behavior. The post-start old-row check remains unexecuted and separately gated.

Direct disposable-copy SQL provides no Chord commit or outbox replication evidence. A normal start does not prove worker or other-host cache invalidation, central Settings discovery, or retirement-job completion. Separate runtime and outbox approval remains required, and this candidate does not supply or approve that procedure.

The targeted reference allowlist is not a whole-store reference inventory. The textual references reported by ansible-ctrl still require whole-store classification and explicit owner acceptance. Main must record the exact-revision container results separately. ansible-ctrl must independently review and rehearse the exact artifacts; the patched diagnostic run is not official artifact evidence, and official rehearsal remains pending. No synthetic result, rehearsal, or review recorded here approves real execution.
