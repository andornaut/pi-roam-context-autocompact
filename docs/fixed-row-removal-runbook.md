# Fixed-row internal removal evaluation runbook

Status: CONDITIONAL REAL-RUN CANDIDATE. Disposable-copy work is evaluation only. `--live-store` is permitted only for the exact real run after every expanded condition in this document is met and evidenced. Until then, no live-store use is authorized. Pre-execution conditions gate migration. Migration, start, and post-start conditions are evidenced at their scheduled steps and remain mandatory.

The owner exact answer is: "Approve only after the expanded conditions below are met and evidenced; no further scope question if all pass (recommended)".

This is conditional real-run approval, not immediate execution or unconditional execution approval. The agent coordinates and receives statuses and counts only; ansible-ctrl executes real-run actions. The agent must not access a real, live, or worker store or stop or start a service. Repository review, commit, integration, and push of the exact reviewed revision are preparation under the owner conditional scope. Plugin deployment, update, apply, publication, and tagging are not authorized by this runbook.

## Attestation option semantics

Every CLI command and API call requires exactly one attestation. The CLI accepts `--disposable-copy` or `--live-store`, and rejects both flags, neither flag, and duplicate flags. Existing API callers that supply `disposableCopy: true` without a `liveStore` field remain valid. A live API caller supplies `disposableCopy: false` and `liveStore: true`.

| Attestation          | CLI flag            | Report `scope`                 | Authorized meaning                                                          |
| -------------------- | ------------------- | ------------------------------ | --------------------------------------------------------------------------- |
| Disposable copy      | `--disposable-copy` | `disposable-server-store-only` | Evaluation on an operator-supplied disposable copy only                     |
| Conditional live run | `--live-store`      | `live-server-store-only`       | Operator attestation for the exact real run under the conditional checklist |

Preflight, backup, verification, and restore reports state the actual attestation scope. Restore keeps its existing `restore-copy-verified` status. Migration results, postflight behavior, and rerun refusal are unchanged.

`--live-store` is only an operator attestation. It is not proof of the path, backup, maintenance window, release, or owner conditions. It does not weaken any preflight, backup correspondence, full-address read, trigger refusal, transaction, revision predicate, integrity, rollback, postflight, or rerun check. No other option or override is added.

## Candidate scope and fixed-row policy

The candidate targets only the operator-supplied server SQLite store identified by `--store`. It does not discover stores. The selected attestation does not establish path provenance. Disposable-copy commands remain evaluation only. Live-store commands are restricted by the conditional checklist below.

The candidate requires, identically for both attestation modes:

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

The old and new revision numbers are read from the reviewed documents and validated as positive safe integers. They are not compatibility constants. A row with zero, two, or a non-base revision is outside this candidate and is refused.

## Reference and reviewed-comparison boundaries

The reference inventory and the reviewed logical snapshot use explicit table and column allowlists:

- Targeted old and new rows are read from `pi.things.store:pi.things.things`, `pi.things.store:pi.things.places`, and `pi.things.store:pi.things.kind-forms` using their reviewed physical columns.
- Documents and revision content are read only for the exact old and new Context value addresses: `owner`, `namespace`, `kind`, and `key` must all match the expected value name, `chord` namespace, and supplied thing ID. Revision selection also restricts document IDs through that address predicate. A separate identity-only collision scan refuses same-key rows with another owner or address. Unrelated document rows, metadata, and revision content are not selected.
- Reference matches use normalized identity keys and return identity columns only. Things use `thing`, `kind`, `madeByKey`, and `view`; documents use `owner`, `namespace`, `kind`, and `key`; roles use `at`, `partyKey`, `sourceKey`, and `byKey`. Role JSON payloads are not scanned.
- Targeted document `meta` and `host` are read only to require their actual null shape, using the full address restriction above. `chord_tables` uses a restricted `name` or `definition` match and returns only `name`. Plugin-state plugin-identity matching uses `boundary` only and returns `source` solely for reporting; candidate rows have their boundary entries parsed for `{ plugin, version }` identity classification. Thing-ID checks inspect both `source` and `boundary` references. Requests, paths, and other payload columns are not scanned.
- Relevant outbox detection runs a SQL `LIKE` restriction on the allowlisted `writes` column and returns only `seq`. Outbox payloads are not returned or compared.
- Reviewed schema objects are limited to the named tables and their indexes or triggers. Triggers on every mutated table are refused. Chord schema and `chord_meta` rows are compared for reviewed correspondence. No aggregate sequence maxima are read for allocation and no retirement sequence is allocated.

Unrelated tables and columns are not compared. Plugin-state comparison covers only relevant source identifiers, not complete rows. The reviewed logical snapshot is not a complete store snapshot and does not prove unrelated-row preservation. The targeted reference allowlist is not the required whole-store reference inventory. Before any live-store use, ansible-ctrl must separately classify every old and new reference in excluded tables and columns and record its match to the owner's existing conditional acceptance in request `01a2b311-5e08-7040-b30d-547abba8c6ef`. Matching evidence does not require another scope question. Any new or different reference stops the run for separate explicit scope.

ansible-ctrl reported textual old and new references in Markdown revisions and plugin-state, control, sessions, workspaces, and requests records. Those references may remain and must not be deleted implicitly. They require whole-store classification and a recorded match to the owner's existing conditional acceptance in request `01a2b311-5e08-7040-b30d-547abba8c6ef` before any live-store use. Matching evidence does not require another scope question. Any new or different reference stops the run for separate explicit scope. The candidate does not classify or remove them.

A server-store backup alone is not enough. The backup command copies only the server SQLite store, and its correspondence check covers only the reviewed logical snapshot. Reviewed correspondence remains narrower than whole-store correspondence. This is not whole-store correspondence proof and not a whole-Pi backup. Whole-store or whole-Pi backup and rollback proof remains a separate owner prerequisite before any live-store use. Database-wide `integrity_check` and `foreign_key_check` remain required, but they do not expand the reviewed comparison.

Postflight proves the reviewed survivor rows are unchanged and the old document, its one base, and the other targeted old rows are absent. It does not prove unrelated-row preservation or that old identities are absent from excluded tables, columns, plugin-state payloads, worker stores, or other records.

## Official rehearsal evidence and limits

Official disposable-copy rehearsal passed in message `6af784b3-4c67-4d21-8446-b7360361ec02`. It compared 77 tables and 1547 rows, found only the five intended row deletions, produced an identical restore, and refused a second migrate.

That rehearsal has explicit limits:

- It used an older 05:28 backup. Newer live rows require fresh evidence.
- Worker stores were not checked.
- It does not satisfy the fresh backup, fresh preflight, public verification, worker, runtime, or post-start conditions for this live-option revision.
- Repeated official rehearsal is required for this live-option revision before any fresh real-run evidence is collected.

The 05:28 backup is not sufficient. A patched diagnostic run is not official artifact evidence. Main must independently review and gate the exact live-option artifacts, integrate them, and arrange the repeated official rehearsal.

## Public verification access and labels

ansible-ctrl message `b8f2c5e6` names Andornaut's signed-in Pi Roam page as the public-API principal through its question tool. The lead agent session is not the principal and has no UI verification role. No session permission change is needed or permitted. Its current `may=[read]` visibility, inert Root, and lack of kind tools do not provide threshold-pair or central-discovery evidence, and agent UI verification remains unavailable. If the designated principal cannot demonstrate the required reads, an authorized principal or owner-approved access is required and the procedure stops.

Before each pre-stop and post-start verification, record objective proof of actual read access at that time: principal identity, timestamp, exact deployed plugin source revision, and operator-held question-tool or equivalent visual evidence showing successful reads of both threshold fields and central Settings entries. Role labels, `may=[read]`, an inert Root, or tool exposure alone do not prove access. Agent-facing evidence excludes threshold values and limits comparison results to equal or not-equal outcomes, names, and counts. No plugin update or apply is authorized by this runbook or permitted between main's confirmation and ansible-ctrl's report.

Main reply `5e90db5d` supplies the source-verified labels. The principal reads values locally and returns comparison and count evidence without threshold values:

- Pre-stop Things navigation is `Things -> Root -> Context autocompact -> Settings`. Read both rows and the fields `Background compaction target (KiB)` and `Blocking safety threshold (KiB)`. Return pair and name equal or not-equal results and the count of two rows. A not-equal result stops before migration. Do not send threshold values to the agent.
- Central discovery uses the central listed app navigation `Plugin settings -> Root -> Context autocompact`. Record the central discovery result, visible entry count, and presence of embedded Settings forms without threshold values.
- Post-start, use `Things -> Root -> Context autocompact -> Settings` for the surviving row. Return pair and name equal or not-equal results against the item 3 baseline and the count of exactly one visible Settings thing. Any not-equal result fails verification. Repeat the central discovery and embedded-form check without threshold values.

At this review, the exact currently deployed plugin source revision is `01926a4585b981fc0da5bb95ec07d9903a7803a3`. Item 2 must record the then-current exact deployed revision again before the real run, separately from the live-option evaluator commit. Record the actual deployed revision at each confirmation and at post-start. This hash does not prove the evaluator artifact is deployed and satisfies item 11 only when it matches item 2's deployed release.

## Conditional real-run checklist

Every pre-execution item requires objective recorded evidence before migration. If any pre-execution item is missing or fails, `--live-store` remains unauthorized. Migration, start, and post-start items require evidence at their scheduled steps. The owner selected the expanded conditional scope, including the listed leftover text and the direct-SQL procedure, subject to all conditions being evidenced.

1. **Reviewed live-option artifacts and repeated rehearsal.** Record the exact live-option commit and all three file hashes, main's independent gate result, and a repeated official rehearsal on those exact artifacts. The rehearsal evidence must include table and row counts, only the five intended deletions, identical restore, and refused second migrate.
2. **Named operator, public-API principal, deployed release, evaluator artifact, and idle boundary.** Record the named operator, the designated public-API principal, the exact deployed plugin release and its then-current exact deployed plugin source revision, the live-option evaluator commit from item 1 as a separate documentation artifact, the idle maintenance boundary with its start, end, and objective idle evidence, and the initial actual-read-access evidence required by the public verification section. At this review the deployed revision is `01926a4585b981fc0da5bb95ec07d9903a7803a3`; record the then-current exact revision again before the real run. Do not treat the evaluator commit as the deployed release or infer a plugin deployment. Placeholders in this document are not evidence.
3. **Pre-stop public baseline with proven access.** After items 1 and 2 and before the idle stop, the designated principal must satisfy the access-evidence requirements above, then use the supplied Things and central labels to record the fresh survivor names and their equal or not-equal result, pair equal or not-equal results, the count of two visible Settings rows, and the central Plugin settings discovery baseline. Record the timestamp and question-tool comparison and count evidence without threshold values. A not-equal pair or name result stops before migration. If actual read access cannot be proven, stop and do not substitute the lead session or infer access. This public baseline is not a substitute for offline preflight.
4. **Idle stop and service configuration.** At the approved idle boundary, ansible-ctrl records the `systemctl --user pi-roam.service stop` action, the `Restart=always` configuration, and service statuses and counts. The agent receives statuses and counts only. Any failure before the approved live migration, including a failed backup, restore proof, or offline preflight, means do not migrate, leave the original store untouched, and, if the service was stopped, ansible-ctrl starts it with the approved `systemctl --user pi-roam.service start` and verifies service and plugin recovery. No restore is needed when the store is unchanged. Otherwise the service remains stopped through backup, restore proof, offline preflight, migration, and postflight, and start occurs only after successful postflight or under the post-migration failure recovery procedure below.
5. **Fresh full backup and tool backup.** After the idle stop, ansible-ctrl creates a fresh full backup of `~/.local/share/pi/pis/default` in a new `0700` folder under `~/.local/state/pi-roam-migrations`, plus the tool server-store backup. Record the new folder mode, fresh timestamp, complete file manifest, file counts and hashes, source and backup identity, and distinct paths. The older 05:28 backup cannot satisfy this item.
6. **Pre-execution rollback proof in a separate location.** Restore the fresh full backup to a separate new location and compare every file byte for byte, including any database sidecars present. Record the manifest comparison and restore counts. The original store remains untouched. The candidate `restore` command only creates a new distinct copy and does not replace the original store. This proof is not failure recovery.
7. **Fresh offline preflight.** Run fresh offline preflight on a copy of the fresh full backup and record `migrationAllowed: true`, the one-base `none` inventory, positive revisions, pair equal or not-equal results, name comparison with the item 3 public baseline, integrity results, and the actual report scope. Do not send threshold values to the agent. A stale copy or the 05:28 backup is not evidence. No public-API verification is scheduled while Pi Roam is stopped.
8. **Whole-store reference classification and existing owner acceptance.** Record the classification of every old and new reference across the whole store, including the exact leftover text listed in message `6af784b3-4c67-4d21-8446-b7360361ec02`: Markdown revisions and plugin-state, control, sessions, workspaces, and requests records. Record counts and locations and match the evidence to the owner's existing conditional acceptance in request `01a2b311-5e08-7040-b30d-547abba8c6ef` for that exact listed text. When the evidence matches, record the acceptance match and do not require another scope question. Any new or different reference stops the run and needs separate explicit scope. No reference may be deleted implicitly.
9. **Direct-SQL procedure and existing owner acceptance.** Record the owner's existing conditional acceptance in request `01a2b311-5e08-7040-b30d-547abba8c6ef` for direct SQL without Chord outbox replication and for the exact direct-SQL procedure. When the evidence matches that accepted procedure, record the acceptance match and do not require another scope question. Any new or different procedure stops the run and needs separate explicit scope. This acceptance does not replace the post-start runtime, worker, outbox, or retirement-job checks.
10. **Approved live-option migrate and postflight.** Only after items 1 through 9 are evidenced may ansible-ctrl execute the exact reviewed live-option migrate with `--live-store` and the fresh tool backup. Record the `live-server-store-only` report scope, the five intended deletions, backup correspondence, transaction and revision-predicate checks, integrity and foreign-key results, postflight counts, and refused rerun. The agent does not execute the migration.
11. **Start and expanded verification with proven access.** After successful postflight, ansible-ctrl performs the approved `systemctl --user pi-roam.service start` action with `Restart=always`. Before repeating visual verification, record fresh objective proof of the designated principal's actual read access for the exact deployed plugin source revision. No plugin update or apply is authorized by this runbook or permitted between main's confirmation and ansible-ctrl's report. The designated principal repeats the survivor name, pair equal or not-equal result against item 3, visible Settings count, and central Plugin settings discovery verification using `Things -> Root -> Context autocompact -> Settings` and `Plugin settings -> Root -> Context autocompact`, without sending threshold values to the agent, together with the following objective checks:
    - Pair and display-name equal or not-equal evidence against item 3, with any not-equal result failing verification, exactly one visible Settings thing, and central discovery of the surviving Context autocompact entry with its embedded Settings form.
    - Old-row absence in the server store and every worker store.
    - The loaded plugin and workers, with every worker store checked.
    - Relevant outbox rows and retirement jobs, including their counts and completion state.
    - The exact running plugin source revision matching item 2's recorded deployed release, not the live-option evaluator artifact commit.

A normal start alone does not prove cache invalidation, central discovery, worker state, or retirement-job completion. Each item requires its own recorded check.

### Pre-migration failure after the stop

Any failure before the approved live migration means do not migrate and leave the original store untouched. This includes a failed backup, restore proof, offline preflight, reference classification, or acceptance check. If the service was stopped, ansible-ctrl starts it with the approved `systemctl --user pi-roam.service start` and verifies service and plugin recovery. No restore is needed when the store is unchanged.

### Post-migration failure recovery

After an approved live migration, any failure requires stop. ansible-ctrl must preserve the failed data directory aside before restoring the fresh full backup to the original data directory, then start and verify. Delete nothing. The owner conditionally approved this external operator recovery only under that conditional approval. ansible-ctrl executes the separate recovery procedure and records file-by-file evidence for both the kept failed directory and the restored files. Keep sessions quiet until ansible-ctrl reports the result. Conversations written after start and before rollback exist only in the kept failed directory. This matches ansible-ctrl message `7458c2b2`. Recovery is separate from the candidate `restore` command, which only creates a new distinct copy and never replaces a store. Do not retry the migration automatically.

## Required sequence

1. Repeated rehearsal and the named evaluator artifact and deployed plugin release come first, recorded separately.
2. Before the idle stop, the designated public-API principal records fresh survivor names and their equal or not-equal result, pair equal or not-equal results, the count of two visible Settings rows, and the central discovery baseline only after objective proof of actual read access and without sending threshold values to the agent. A not-equal result stops before migration.
3. Stop at the idle boundary, create the fresh full and tool backups, and prove separate-location restore.
4. Run fresh offline preflight on a copy of the fresh backup and complete reference classification and direct-SQL acceptance under items 8 and 9.
5. Only then may the approved live-option migrate and postflight occur.
6. After start, repeat public survivor name and pair equal or not-equal results and central discovery verification only after fresh proof of actual read access, together with exactly one visible Settings thing, old-row absence, worker stores, loaded plugin and workers, outbox or retirement jobs, and the exact running plugin source revision matching item 2's deployed release rather than the evaluator artifact commit. Any not-equal result fails verification. No plugin update or apply is authorized by this runbook or permitted between main's confirmation and ansible-ctrl's report. Do not send threshold values to the agent.

The agent coordinates and receives statuses and counts only; ansible-ctrl executes every real-run action. No restore may replace a store through the candidate `restore` command. External failure recovery is permitted only under the conditional approval described above.

**Pre-migration failure branch.** Any failure before the approved live migration means do not migrate and leave the original store untouched. If the service was stopped, ansible-ctrl starts it with the approved `systemctl --user pi-roam.service start` and verifies service and plugin recovery. No restore is needed when the store is unchanged.

**Post-migration failure branch.** Preserve the failed data directory aside before restoring the fresh full backup to the original data directory, delete nothing, start and verify, and keep sessions quiet until ansible-ctrl reports the result. Conversations written after start and before rollback exist only in the kept failed directory.

## Operator placeholders

Use a separate operator shell for the evaluation procedure. Replace every placeholder with an operator-supplied value. Keep all paths distinct. `BACKUP_FILE` and `RESTORED_COPY` must not exist before their respective commands.

```bash
SCRIPT=docs/evaluate-fixed-row-removal.ts
COPY_STORE=OPERATOR_SUPPLIED_DISPOSABLE_COPY.sqlite
BACKUP_FILE=OPERATOR_SUPPLIED_NEW_BACKUP.sqlite
RESTORED_COPY=OPERATOR_SUPPLIED_NEW_RESTORED_COPY.sqlite
OLD_THING_ID=OPERATOR_SUPPLIED_OLD_THING_UUID
NEW_THING_ID=OPERATOR_SUPPLIED_NEW_THING_UUID
ROOT_WORKSPACE_ID=OPERATOR_SUPPLIED_ROOT_WORKSPACE_UUID
```

Run each command separately and stop on any error or unexpected report. The commands print status and reviewed metadata, not store rows. These commands use `--disposable-copy` and are evaluation only. Do not substitute `--live-store` until every pre-execution conditional checklist item is evidenced and ansible-ctrl is executing the approved real run. Migration, start, and post-start items remain mandatory at their scheduled steps.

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

Require `migrationAllowed: true`, `scope: "disposable-server-store-only"`, empty `differences`, both rows fixed, `history: "none"`, one base revision per row, positive document revisions, and the expected reviewed inventory. If `differences` contains `name` or `pair`, stop. Owner choices and any public configure or rename step are separate later approvals.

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

Both commands require the explicit store path, identities, and exactly one attestation. The first verifies the backup's preflight, integrity, and foreign keys. The second also verifies the source and exact reviewed source/backup correspondence. Do not migrate a missing, stale, unrelated, or reviewed-mismatched backup. These checks do not replace separate whole-store verification.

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

`restore` opens the store and backup read-only, creates a new distinct restored copy from the backup, and verifies its preflight, integrity, foreign keys, reviewed backup correspondence, and actual attestation scope. It does not replace, rename, quarantine, or delete any store. No restore may replace a store through this command. It is not whole-store restore proof. Replacing a store, handling SQLite sidecars, or restoring runtime state requires a separate explicitly approved procedure.

## Evidence boundary

The committed tests use synthetic UUIDs, numeric document IDs, and temporary SQLite fixtures. The real-shape fixture has old revision 3, new revision 2, and one base per document. Refusal cases cover zero and two revisions, non-base revisions, `latest`, and `rewindable`. A synthetic foreign-key restriction fails the late targeted kind-form delete after earlier deletes, and test-only full snapshots verify complete rollback only on those synthetic fixtures. No triggers are used for that rollback proof.

Authorizer and SQL-shape regressions deny an unrelated sentinel read and check targeted document, revision, plugin-state, and outbox queries, including same-key different-owner collisions. The evaluator itself uses reviewed logical snapshots, not test-only full snapshots.

Synthetic `liveStore` option-wiring tests use temporary fixtures only to prove flag and API validation, actual report scopes, identical migration results and snapshots, postflight, rerun refusal, and restore behavior. They are not real-store evidence and do not satisfy any conditional real-run checklist item.

The public `kindServer` check is synthetic non-fixed evidence that the current plugin does not reseed a removed old kind through public removal. It is not fixed-row SQL evidence or deployed proof.

Main separately verified deployed-source evidence at revision `01926a4585b981fc0da5bb95ec07d9903a7803a3`: `plugin.ts` declares only `andornaut.context-autocompact`, runtime files register no old kind, and the loaded plugin list contains only the new plugin. A working-tree test alone does not prove deployed behavior or satisfy the deployed-release running-revision check in item 11. The post-start old-row check remains unexecuted until the conditional procedure reaches that step.

Direct disposable-copy or conditionally approved live SQL provides no Chord commit or outbox replication evidence. The owner's existing conditional acceptance in request `01a2b311-5e08-7040-b30d-547abba8c6ef` applies when the evidence matches the exact accepted direct-SQL procedure and does not require another scope question. Any new or different procedure stops the run for separate explicit scope. Acceptance does not replace runtime or outbox verification. A normal start alone does not prove worker or other-host cache invalidation, central Settings discovery, worker state, or retirement-job completion.

The targeted reference allowlist is not a whole-store reference inventory. The textual references reported by ansible-ctrl still require whole-store classification and a recorded match to the owner's existing conditional acceptance in request `01a2b311-5e08-7040-b30d-547abba8c6ef`. Matching evidence does not require another scope question. Any new or different reference stops the run for separate explicit scope. Main must record the exact-revision container results separately. Repeated official rehearsal of the exact live-option artifacts remains required. No synthetic result, older rehearsal, review, or conditional approval recorded here authorizes immediate real execution.
