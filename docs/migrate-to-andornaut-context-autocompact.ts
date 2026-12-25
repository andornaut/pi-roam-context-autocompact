// One-time internal-schema migration from the previous plugin identity.
// Run only with Pi Roam stopped and before starting the renamed release:
// node docs/migrate-to-andornaut-context-autocompact.ts --backup BACKUP.sqlite STORE.sqlite
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { backup, DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { pathToFileURL } from "node:url";

const OLD = "pi-roam-context-autocompact";
const NEW = "andornaut.context-autocompact";
const THINGS = "pi.things.store:pi.things.things";
const PLACES = "pi.things.store:pi.things.places";
const KIND_FORMS = "pi.things.store:pi.things.kind-forms";
const DOCUMENT_IDENTITY_FIELDS = [
  "owner",
  "namespace",
  "kind",
  "meta",
  "host",
] as const;
const DOCUMENT_ADDRESS_FIELDS = ["owner", "namespace", "kind"] as const;

type Row = Record<string, SQLOutputValue>;
type MigrationCounts = {
  readonly things: number;
  readonly places: number;
  readonly kindForms: number;
  readonly documents: number;
};
type KindFormChange = {
  readonly after: Row;
  readonly before: Row;
  readonly removeBefore: boolean;
};
type KindFormPlan = {
  readonly changes: readonly KindFormChange[];
  readonly hasTicks: boolean;
};
type DocumentChange = {
  readonly after: Row;
  readonly before: Row;
  readonly addressChanged: boolean;
  readonly identityChanged: boolean;
};

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const rows = (
  db: DatabaseSync,
  sql: string,
  ...params: SQLOutputValue[]
): Row[] =>
  (db.prepare(sql).all(...params) as Row[]).map((row) => ({ ...row }));
const row = (
  db: DatabaseSync,
  sql: string,
  ...params: SQLOutputValue[]
): Row | undefined => {
  const found = db.prepare(sql).get(...params) as Row | undefined;
  return found === undefined ? undefined : { ...found };
};
const replace = (value: string): string => value.replaceAll(OLD, NEW);
const like = (value: string): string => `%${value}%`;
const hasOld = (value: SQLOutputValue): boolean =>
  typeof value === "string" && value.includes(OLD);
const replacedValue = (value: SQLOutputValue): SQLOutputValue =>
  typeof value === "string" ? replace(value) : value;

/** Backs up and migrates one server store. Existing backups and conflicting new data are refused. */
export async function migrateStore(
  databasePath: string,
  backupPath: string,
): Promise<MigrationCounts> {
  const database = resolve(databasePath);
  const backupFile = resolve(backupPath);
  if (database === backupFile) {
    throw new Error("the backup must be a different file from the store");
  }
  if (existsSync(backupFile)) {
    throw new Error(`backup already exists: ${backupFile}`);
  }
  if (!existsSync(database)) {
    throw new Error(`store does not exist: ${database}`);
  }

  const db = new DatabaseSync(database);
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    await backup(db, backupFile);
    let transaction = false;
    try {
      db.exec("BEGIN IMMEDIATE;");
      transaction = true;
      assertNoPendingOldWrites(db);
      assertNoUnsupportedOldChordTables(db);
      const thingColumns = assertNoThingConflicts(db);
      requireColumns(db, PLACES, ["thing", "workspace", "kind"]);
      const kindFormPlan = planKindFormChanges(db);
      const documentChanges = planDocumentChanges(db);

      const things = migrateThings(db, thingColumns);
      const places = migratePlaces(db);
      const kindForms = applyKindFormChanges(db, kindFormPlan);
      const documents = applyDocumentChanges(db, documentChanges);
      assertNoOldCurrentNames(db);
      assertIntegrity(db);

      const result = { things, places, kindForms, documents };
      db.exec("COMMIT;");
      transaction = false;
      return result;
    } catch (error) {
      if (transaction) {
        try {
          db.exec("ROLLBACK;");
        } catch {
          // Keep the error that caused the migration to stop.
        }
      }
      throw error;
    }
  } finally {
    db.close();
  }
}

/** Refuses old writes that could otherwise be applied after the identity change. */
function assertNoPendingOldWrites(db: DatabaseSync): void {
  requireColumns(db, "chord_outbox", ["seq", "writes"]);
  const pending = row(
    db,
    "SELECT seq FROM chord_outbox WHERE writes LIKE ? LIMIT 1",
    like(OLD),
  );
  if (pending !== undefined) {
    throw new Error(
      "the store has pending writes for the old plugin; stop Pi and quiesce it first",
    );
  }
}

/** This migration handles current identity fields, not physical Chord tables or their definitions. */
function assertNoUnsupportedOldChordTables(db: DatabaseSync): void {
  requireColumns(db, "chord_tables", ["name", "definition"]);
  const recorded = row(
    db,
    "SELECT name FROM chord_tables WHERE name LIKE ? OR definition LIKE ? LIMIT 1",
    like(OLD),
    like(OLD),
  );
  if (recorded !== undefined) {
    throw new Error(`unsupported old chord table: ${String(recorded.name)}`);
  }
  const physical = row(
    db,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ? LIMIT 1",
    like(OLD),
  );
  if (physical !== undefined) {
    throw new Error(`unsupported old chord table: ${String(physical.name)}`);
  }
}

/** Returns the thing columns after refusing ambiguous old and new thing identities. */
function assertNoThingConflicts(db: DatabaseSync): Set<string> {
  const columns = requireColumns(db, THINGS, [
    "thing",
    "kind",
    "madeBy",
    "madeByKey",
  ]);
  const conditions = thingConditions(columns);
  const oldThings = rows(
    db,
    `SELECT thing FROM ${quote(THINGS)} WHERE ${conditions.join(" OR ")} LIMIT 1`,
    ...conditions.map(() => like(OLD)),
  );
  const newThings = rows(
    db,
    `SELECT thing FROM ${quote(THINGS)} WHERE ${conditions.join(" OR ")} LIMIT 1`,
    ...conditions.map(() => like(NEW)),
  );
  if (oldThings.length > 0 && newThings.length > 0) {
    throw new Error(
      "old and new thing identities both exist; migrate before installing the renamed plugin",
    );
  }
  return columns;
}

/** Updates only current thing identity columns, preserving ids, names, and version columns. */
function migrateThings(db: DatabaseSync, columns: Set<string>): number {
  const sets = [
    "kind = REPLACE(kind, ?, ?)",
    "madeBy = REPLACE(madeBy, ?, ?)",
    "madeByKey = REPLACE(madeByKey, ?, ?)",
  ];
  const conditions = thingConditions(columns);
  if (columns.has("view")) {
    sets.push("view = REPLACE(view, ?, ?)");
  }
  const params: SQLOutputValue[] = sets.flatMap(() => [OLD, NEW]);
  params.push(...conditions.map(() => like(OLD)));
  return Number(
    db
      .prepare(
        `UPDATE ${quote(THINGS)} SET ${sets.join(", ")} WHERE ${conditions.join(" OR ")}`,
      )
      .run(...params).changes,
  );
}

/** Updates the kind cached on each current place row. */
function migratePlaces(db: DatabaseSync): number {
  return Number(
    db
      .prepare(
        `UPDATE ${quote(PLACES)} SET kind = REPLACE(kind, ?, ?) WHERE kind LIKE ?`,
      )
      .run(OLD, NEW, like(OLD)).changes,
  );
}

/** Plans kind-form identity changes and refuses conflicting old and new forms before writing. */
function planKindFormChanges(db: DatabaseSync): KindFormPlan {
  const columns = requireColumns(db, KIND_FORMS, ["kind"]);
  const hasTicks = columns.has("ticks");
  const forms = rows(db, `SELECT * FROM ${quote(KIND_FORMS)}`);
  const byKind = new Map<string, Row>();
  for (const form of forms) {
    if (typeof form.kind !== "string") {
      throw new Error("kind-forms contains a non-text kind");
    }
    if (byKind.has(form.kind)) {
      throw new Error(`kind-forms contains a duplicate kind: ${form.kind}`);
    }
    byKind.set(form.kind, form);
  }

  const changing = forms.filter(
    (form) => hasOld(form.kind) || (hasTicks && hasOld(form.ticks)),
  );
  const changes: KindFormChange[] = changing.map((before) => {
    const after: Row = { ...before, kind: replace(before.kind as string) };
    if (hasTicks) {
      after.ticks = replacedValue(before.ticks!);
    }
    return { after, before, removeBefore: false };
  });
  const changingRows = new Set(changing);
  const targets = new Set<string>();
  const duplicates = new Set<Row>();
  for (const change of changes) {
    const target = change.after.kind as string;
    if (targets.has(target)) {
      throw new Error(`old and new kind forms differ: ${target}`);
    }
    targets.add(target);
    const existing = byKind.get(target);
    if (existing === undefined || existing === change.before) {
      continue;
    }
    if (changingRows.has(existing) || !sameKindForm(change.after, existing)) {
      throw new Error(`old and new kind forms differ: ${target}`);
    }
    duplicates.add(change.before);
  }
  return {
    hasTicks,
    changes: changes.map((change) => ({
      ...change,
      removeBefore: duplicates.has(change.before),
    })),
  };
}

/** Compares every kind-form column except the identity being renamed. */
function sameKindForm(after: Row, existing: Row): boolean {
  const keys = new Set([...Object.keys(after), ...Object.keys(existing)]);
  for (const key of keys) {
    if (key !== "kind" && after[key] !== existing[key]) {
      return false;
    }
  }
  return true;
}

/** Applies planned kind-form changes without touching version or fingerprint columns. */
function applyKindFormChanges(db: DatabaseSync, plan: KindFormPlan): number {
  let count = 0;
  for (const change of plan.changes) {
    if (change.removeBefore) {
      db.prepare(`DELETE FROM ${quote(KIND_FORMS)} WHERE kind = ?`).run(
        change.before.kind!,
      );
    } else if (plan.hasTicks) {
      db.prepare(
        `UPDATE ${quote(KIND_FORMS)} SET kind = ?, ticks = ? WHERE kind = ?`,
      ).run(change.after.kind!, change.after.ticks!, change.before.kind!);
    } else {
      db.prepare(`UPDATE ${quote(KIND_FORMS)} SET kind = ? WHERE kind = ?`).run(
        change.after.kind!,
        change.before.kind!,
      );
    }
    count += 1;
  }
  return count;
}

/** Plans document identity changes and refuses ambiguous old/new addresses before writing. */
function planDocumentChanges(db: DatabaseSync): DocumentChange[] {
  requireColumns(db, "chord_documents", [
    "id",
    "owner",
    "namespace",
    "kind",
    "key",
    "meta",
    "host",
    "retired_at",
  ]);
  const documents = rows(
    db,
    "SELECT id, owner, namespace, kind, key, meta, host, retired_at FROM chord_documents",
  );
  const changes = documents.map((before): DocumentChange => {
    const after = { ...before };
    for (const field of DOCUMENT_IDENTITY_FIELDS) {
      after[field] = replacedValue(before[field]!);
    }
    return {
      after,
      before,
      addressChanged: DOCUMENT_ADDRESS_FIELDS.some(
        (field) => after[field] !== before[field],
      ),
      identityChanged: DOCUMENT_IDENTITY_FIELDS.some(
        (field) => after[field] !== before[field],
      ),
    };
  });
  assertDocumentAddressConflicts(changes);
  return changes;
}

/** Checks the live-document unique index and refuses targets occupied before the migration. */
function assertDocumentAddressConflicts(
  changes: readonly DocumentChange[],
): void {
  const beforeLive = new Map<string, string>();
  const afterLive = new Map<string, string>();
  for (const change of changes) {
    const id = String(change.before.id);
    if (change.before.retired_at === null) {
      const address = documentAddress(change.before);
      const occupied = beforeLive.get(address);
      if (occupied !== undefined && occupied !== id) {
        throw new Error(
          `old and new chord document address conflict: ${address}`,
        );
      }
      beforeLive.set(address, id);
    }
    if (change.after.retired_at === null) {
      const address = documentAddress(change.after);
      const occupied = afterLive.get(address);
      if (occupied !== undefined && occupied !== id) {
        throw new Error(
          `old and new chord document address conflict: ${address}`,
        );
      }
      afterLive.set(address, id);
    }
  }
  for (const change of changes) {
    if (!change.addressChanged || change.after.retired_at !== null) {
      continue;
    }
    const address = documentAddress(change.after);
    const occupied = beforeLive.get(address);
    if (occupied !== undefined && occupied !== String(change.before.id)) {
      throw new Error(
        `old and new chord document address conflict: ${address}`,
      );
    }
  }
}

/** Applies only current document identity fields; keys and revision content are not touched. */
function applyDocumentChanges(
  db: DatabaseSync,
  changes: readonly DocumentChange[],
): number {
  let documents = 0;
  for (const { after, before, identityChanged } of changes) {
    if (!identityChanged) {
      continue;
    }
    db.prepare(
      "UPDATE chord_documents SET owner = ?, namespace = ?, kind = ?, meta = ?, host = ? WHERE id = ?",
    ).run(
      after.owner!,
      after.namespace!,
      after.kind!,
      after.meta!,
      after.host!,
      before.id!,
    );
    documents += 1;
  }
  return documents;
}

/** Returns an address without its host, matching Chord's live-document uniqueness rule. */
function documentAddress(document: Row): string {
  return JSON.stringify([
    document.owner,
    document.namespace,
    document.kind,
    document.key,
  ]);
}

/** Checks that no targeted current record still names the old identity. */
function assertNoOldCurrentNames(db: DatabaseSync): void {
  const thingColumns = requireColumns(db, THINGS, [
    "kind",
    "madeBy",
    "madeByKey",
  ]);
  const conditions = thingConditions(thingColumns);
  const remainingThing = row(
    db,
    `SELECT thing FROM ${quote(THINGS)} WHERE ${conditions.join(" OR ")} LIMIT 1`,
    ...conditions.map(() => like(OLD)),
  );
  if (remainingThing !== undefined) {
    throw new Error(
      `an old thing identity remains: ${String(remainingThing.thing)}`,
    );
  }
  const remainingPlace = row(
    db,
    `SELECT thing FROM ${quote(PLACES)} WHERE kind LIKE ? LIMIT 1`,
    like(OLD),
  );
  if (remainingPlace !== undefined) {
    throw new Error(
      `an old place identity remains: ${String(remainingPlace.thing)}`,
    );
  }
  const formColumns = requireColumns(db, KIND_FORMS, ["kind"]);
  const formConditions = ["kind LIKE ?"];
  if (formColumns.has("ticks")) {
    formConditions.push("ticks LIKE ?");
  }
  const remainingForm = row(
    db,
    `SELECT kind FROM ${quote(KIND_FORMS)} WHERE ${formConditions.join(" OR ")} LIMIT 1`,
    ...formConditions.map(() => like(OLD)),
  );
  if (remainingForm !== undefined) {
    throw new Error(`an old kind form remains: ${String(remainingForm.kind)}`);
  }
  const remainingDocument = row(
    db,
    "SELECT id FROM chord_documents WHERE owner LIKE ? OR namespace LIKE ? OR kind LIKE ? " +
      "OR meta LIKE ? OR host LIKE ? LIMIT 1",
    like(OLD),
    like(OLD),
    like(OLD),
    like(OLD),
    like(OLD),
  );
  if (remainingDocument !== undefined) {
    throw new Error(
      `an old chord document remains: ${String(remainingDocument.id)}`,
    );
  }
}

/** Returns the targeted thing conditions, including view when the current table has it. */
function thingConditions(columns: Set<string>): string[] {
  const conditions = ["kind LIKE ?", "madeBy LIKE ?", "madeByKey LIKE ?"];
  if (columns.has("view")) {
    conditions.push("view LIKE ?");
  }
  return conditions;
}

/** Runs SQLite's integrity check before the migration commits. */
function assertIntegrity(db: DatabaseSync): void {
  const integrity = rows(db, "PRAGMA integrity_check");
  if (
    integrity.length === 0 ||
    integrity.some((result) => result.integrity_check !== "ok")
  ) {
    const details = integrity
      .map((result) => String(result.integrity_check))
      .join("; ");
    throw new Error(`store integrity check failed: ${details}`);
  }
}

/** Returns the current column names and refuses an incomplete store table. */
function requireColumns(
  db: DatabaseSync,
  table: string,
  required: readonly string[],
): Set<string> {
  const columns = rows(db, `PRAGMA table_info(${quote(table)})`);
  const names = new Set(
    columns.map((column) => {
      if (typeof column.name !== "string") {
        throw new Error(`${table}: invalid column name`);
      }
      return column.name;
    }),
  );
  const missing = required.filter((name) => !names.has(name));
  if (missing.length > 0) {
    throw new Error(`${table}: missing current columns: ${missing.join(", ")}`);
  }
  return names;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length !== 3 || args[0] !== "--backup") {
    throw new Error(
      "usage: node docs/migrate-to-andornaut-context-autocompact.ts " +
        "--backup BACKUP.sqlite STORE.sqlite",
    );
  }
  const result = await migrateStore(args[2]!, args[1]!);
  console.log(
    JSON.stringify({
      status: "migrated",
      backup: resolve(args[1]!),
      ...result,
    }),
  );
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main();
}
