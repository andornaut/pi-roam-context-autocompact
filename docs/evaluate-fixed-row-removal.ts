// Evaluation-only fixed-row internal removal for operator-supplied disposable SQLite copies.
// This is not a public Context tool and does not discover stores or approve real-store execution.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  backup as sqliteBackup,
  DatabaseSync,
  type SQLOutputValue,
} from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const OLD_PLUGIN = "pi-roam-context-autocompact";
export const NEW_PLUGIN = "andornaut.context-autocompact";
export const OLD_KIND = `${OLD_PLUGIN}.settings`;
export const NEW_KIND = `${NEW_PLUGIN}.settings`;
export const OLD_VALUE = `${OLD_PLUGIN}.thresholds`;
export const NEW_VALUE = `${NEW_PLUGIN}.thresholds`;

const THINGS = "pi.things.store:pi.things.things";
const PLACES = "pi.things.store:pi.things.places";
const KIND_FORMS = "pi.things.store:pi.things.kind-forms";
const ROLES = "pi.things.store:pi.things.roles";
const PLUGIN_STATE = "pi.plugin-state.store:pi.plugin-state.source-records";
const HISTORIES = ["none", "latest", "rewindable"] as const;
const SUPPORTED_CHORD_SCHEMA = 4;

const REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  chord_documents: [
    "id",
    "owner",
    "namespace",
    "kind",
    "key",
    "history",
    "created_at",
    "retired_at",
    "meta",
    "revision",
    "version",
    "fingerprint",
    "host",
  ],
  chord_meta: ["singleton", "last_seq", "next_id", "outbox", "outbox_floor"],
  chord_outbox: ["seq", "format", "next_id", "writes"],
  chord_revisions: ["document_id", "seq", "kind", "version", "content"],
  chord_store_schema: ["singleton", "version"],
  chord_tables: ["name", "definition"],
  [KIND_FORMS]: ["kind", "version", "fingerprint", "ticks", "ticks$v", "$v"],
  [PLACES]: ["thing", "workspace", "kind", "archivedAt", "$v"],
  [THINGS]: [
    "thing",
    "kind",
    "name",
    "view",
    "madeBy",
    "madeBy$v",
    "madeByKey",
    "madeAt",
    "fixed",
    "touchedAt",
    "attention",
    "summary",
    "summary$v",
    "summaryVersion",
    "archivedAt",
    "keptBy",
    "keptLayer",
    "keptFile",
    "runsState",
    "runs",
    "runs$v",
    "runsMark",
    "$v",
  ],
};

type Row = Record<string, SQLOutputValue>;
type Snapshot = {
  readonly schema: readonly Row[];
  readonly tables: Readonly<Record<string, readonly Row[]>>;
};
export type HistoryMode = (typeof HISTORIES)[number];
export type ThresholdPair = {
  readonly backgroundKiB: number;
  readonly blockingKiB: number;
};
export type EvaluationOptions = {
  readonly disposableCopy: boolean;
  readonly newThing: string;
  readonly oldThing: string;
  readonly rootWorkspace: string;
  readonly store: string;
};
export type BackupOptions = EvaluationOptions & {
  readonly backup: string;
};
export type RestoreOptions = BackupOptions & {
  readonly restored: string;
};
export type ChainReport = {
  readonly documentId: number;
  readonly fixed: true;
  readonly history: HistoryMode;
  readonly name: string;
  readonly pair: ThresholdPair;
  readonly revision: number;
  readonly revisionCount: 2;
  readonly thing: string;
};
export type ReferenceTableReport = {
  readonly columns: readonly string[];
  readonly rows: number;
};
export type PreflightReport = {
  readonly differences: readonly ("name" | "pair")[];
  readonly inventory: {
    readonly chordTables: number;
    readonly documents: 2;
    readonly kindForms: 2;
    readonly optionalReferences: Readonly<Record<string, ReferenceTableReport>>;
    readonly revisions: 4;
    readonly things: 2;
  };
  readonly migrationAllowed: boolean;
  readonly new: ChainReport;
  readonly old: ChainReport;
  readonly referenceInventory: "explicit-allowlist";
  readonly scope: "disposable-server-store-only";
  readonly status: "preflight-ok";
};
type Needle = {
  readonly identity: string;
  readonly kind: "newPlugin" | "newThing" | "oldPlugin" | "oldThing";
  readonly label: string;
};
type ReferenceContext = {
  readonly column: string;
  readonly needle: Needle;
  readonly row: Row;
};
type ReferenceAllowed = (context: ReferenceContext) => boolean;
type ChainState = {
  readonly document: Row;
  readonly documentId: number;
  readonly form: Row;
  readonly history: HistoryMode;
  readonly name: string;
  readonly pair: ThresholdPair;
  readonly place: Row;
  readonly revisions: readonly Row[];
  readonly thing: Row;
  readonly thingId: string;
};
type Plan = {
  readonly differences: readonly ("name" | "pair")[];
  readonly inventory: PreflightReport["inventory"];
  readonly new: ChainState;
  readonly old: ChainState;
};
export type CliRequest =
  | { readonly command: "preflight"; readonly options: EvaluationOptions }
  | {
      readonly command:
        | "backup"
        | "verify-backup"
        | "verify-backup-pair"
        | "migrate"
        | "postflight";
      readonly options: BackupOptions;
    }
  | { readonly command: "restore"; readonly options: RestoreOptions };

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const rows = (
  db: DatabaseSync,
  sql: string,
  ...params: SQLOutputValue[]
): Row[] =>
  (db.prepare(sql).all(...params) as Row[]).map((row) => ({ ...row }));
const one = (
  db: DatabaseSync,
  sql: string,
  ...params: SQLOutputValue[]
): Row | undefined => {
  const found = db.prepare(sql).get(...params) as Row | undefined;
  return found === undefined ? undefined : { ...found };
};
const text = (value: SQLOutputValue | undefined, field: string): string => {
  if (typeof value !== "string") {
    throw new Error(`${field} is not text`);
  }
  return value;
};
const integer = (value: SQLOutputValue | undefined, field: string): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${field} is not a safe integer`);
  }
  return value;
};
const samePair = (left: ThresholdPair, right: ThresholdPair): boolean =>
  left.backgroundKiB === right.backgroundKiB &&
  left.blockingKiB === right.blockingKiB;
const byJson = (left: Row, right: Row): number => {
  const a = JSON.stringify(left) ?? "";
  const b = JSON.stringify(right) ?? "";
  return a < b ? -1 : a > b ? 1 : 0;
};

function assertOptions(options: EvaluationOptions): void {
  if (options.disposableCopy !== true) {
    throw new Error("an explicit disposable-copy attestation is required");
  }
  if (
    !options.store ||
    !options.oldThing ||
    !options.newThing ||
    !options.rootWorkspace
  ) {
    throw new Error(
      "store, old thing ID, new thing ID, and Root workspace ID are required",
    );
  }
  if (options.oldThing === options.newThing) {
    throw new Error("old and new thing IDs must differ");
  }
}

function existingPath(path: string, label: string): string {
  const resolved = resolve(path);
  if (!existsSync(resolved)) {
    throw new Error(`${label} does not exist: ${resolved}`);
  }
  return resolved;
}

function distinctPaths(paths: readonly string[]): void {
  if (new Set(paths.map((path) => resolve(path))).size !== paths.length) {
    throw new Error("store, backup, and restored paths must be distinct");
  }
}

function openReadOnly(path: string, label: string): DatabaseSync {
  return new DatabaseSync(existingPath(path, label), { readOnly: true });
}

function requireColumns(
  db: DatabaseSync,
  table: string,
  required: readonly string[],
  exact: boolean,
): string[] {
  const columns = rows(db, `PRAGMA table_info(${quote(table)})`);
  if (columns.length === 0) {
    throw new Error(`missing required table: ${table}`);
  }
  const names = columns.map((column) =>
    text(column.name, `${table} column name`),
  );
  const expected = new Set(required);
  const actual = new Set(names);
  const missing = required.filter((name) => !actual.has(name));
  const unexpected = exact ? names.filter((name) => !expected.has(name)) : [];
  if (
    missing.length > 0 ||
    unexpected.length > 0 ||
    (exact && names.length !== required.length)
  ) {
    throw new Error(
      `${table}: schema mismatch; missing=${missing.join(",") || "none"}; ` +
        `unexpected=${unexpected.join(",") || "none"}`,
    );
  }
  return names;
}

function tableColumns(db: DatabaseSync, table: string): string[] | undefined {
  const columns = rows(db, `PRAGMA table_info(${quote(table)})`);
  return columns.length === 0
    ? undefined
    : columns.map((column) => text(column.name, `${table} column name`));
}

function assertIntegrity(db: DatabaseSync, label: string): void {
  const integrity = rows(db, "PRAGMA integrity_check");
  if (
    integrity.length === 0 ||
    integrity.some((row) => row.integrity_check !== "ok")
  ) {
    throw new Error(`${label} integrity check failed`);
  }
  if (rows(db, "PRAGMA foreign_key_check").length > 0) {
    throw new Error(`${label} foreign key check failed`);
  }
}

function snapshot(db: DatabaseSync): Snapshot {
  const schema = rows(
    db,
    "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name",
  );
  const tables: Record<string, readonly Row[]> = {};
  for (const entry of schema) {
    if (
      entry.type === "table" &&
      typeof entry.name === "string" &&
      !entry.name.startsWith("sqlite_")
    ) {
      tables[entry.name] = rows(db, `SELECT * FROM ${quote(entry.name)}`).sort(
        byJson,
      );
    }
  }
  return { schema, tables };
}

function needles(options: EvaluationOptions): readonly Needle[] {
  return [
    { identity: options.oldThing, kind: "oldThing", label: "old thing ID" },
    { identity: options.newThing, kind: "newThing", label: "new thing ID" },
    { identity: OLD_PLUGIN, kind: "oldPlugin", label: "old plugin identity" },
    { identity: NEW_PLUGIN, kind: "newPlugin", label: "new plugin identity" },
  ];
}

function contains(
  value: SQLOutputValue | undefined,
  needle: Needle,
  field: string,
): boolean {
  if (value instanceof Uint8Array) {
    throw new Error(
      `${field} uses an unsupported binary reference representation`,
    );
  }
  return typeof value === "string" && value.includes(needle.identity);
}

function scanReferences(
  db: DatabaseSync,
  table: string,
  options: EvaluationOptions,
  allowed: ReferenceAllowed,
): number {
  const columns = requireColumns(db, table, [], false);
  const found = rows(db, `SELECT * FROM ${quote(table)}`);
  for (const row of found) {
    for (const column of columns) {
      for (const needle of needles(options)) {
        const field = `${table}.${column}`;
        if (
          contains(row[column], needle, field) &&
          !allowed({ column, needle, row })
        ) {
          throw new Error(`unexpected ${needle.label} reference at ${field}`);
        }
      }
    }
  }
  return found.length;
}

const noReferences: ReferenceAllowed = () => false;

function thingReferences(options: EvaluationOptions): ReferenceAllowed {
  return ({ column, needle, row }) => {
    const oldRow = row.thing === options.oldThing;
    const newRow = row.thing === options.newThing;
    if (needle.kind === "oldThing") {
      return oldRow && column === "thing";
    }
    if (needle.kind === "newThing") {
      return newRow && column === "thing";
    }
    const identityColumns = ["kind", "madeBy", "madeByKey", "view"];
    if (needle.kind === "oldPlugin") {
      return oldRow && identityColumns.includes(column);
    }
    return newRow && identityColumns.includes(column);
  };
}

function placeReferences(options: EvaluationOptions): ReferenceAllowed {
  return ({ column, needle, row }) => {
    const oldRow = row.thing === options.oldThing;
    const newRow = row.thing === options.newThing;
    if (needle.kind === "oldThing") {
      return oldRow && column === "thing";
    }
    if (needle.kind === "newThing") {
      return newRow && column === "thing";
    }
    if (needle.kind === "oldPlugin") {
      return oldRow && column === "kind";
    }
    return newRow && column === "kind";
  };
}

function formReferences(): ReferenceAllowed {
  return ({ column, needle, row }) => {
    if (needle.kind === "oldThing" || needle.kind === "newThing") {
      return false;
    }
    const identityColumns = ["kind", "ticks"];
    if (needle.kind === "oldPlugin") {
      return row.kind === OLD_KIND && identityColumns.includes(column);
    }
    return row.kind === NEW_KIND && identityColumns.includes(column);
  };
}

function documentReferences(options: EvaluationOptions): ReferenceAllowed {
  return ({ column, needle, row }) => {
    const oldRow =
      row.key === options.oldThing &&
      row.owner === OLD_VALUE &&
      row.kind === OLD_VALUE;
    const newRow =
      row.key === options.newThing &&
      row.owner === NEW_VALUE &&
      row.kind === NEW_VALUE;
    if (needle.kind === "oldThing") {
      return oldRow && column === "key";
    }
    if (needle.kind === "newThing") {
      return newRow && column === "key";
    }
    const identityColumns = ["host", "kind", "meta", "owner"];
    if (needle.kind === "oldPlugin") {
      return oldRow && identityColumns.includes(column);
    }
    return newRow && identityColumns.includes(column);
  };
}

function assertNoPendingWrites(
  db: DatabaseSync,
  options: EvaluationOptions,
): void {
  for (const row of rows(db, "SELECT seq, writes FROM chord_outbox")) {
    for (const needle of needles(options)) {
      if (contains(row.writes, needle, "chord_outbox.writes")) {
        throw new Error(
          `pending ${needle.label} write at seq ${String(row.seq)}`,
        );
      }
    }
  }
}

function optionalReferenceInventory(
  db: DatabaseSync,
  options: EvaluationOptions,
): Record<string, ReferenceTableReport> {
  const inventory: Record<string, ReferenceTableReport> = {};
  const roleColumns = tableColumns(db, ROLES);
  if (roleColumns !== undefined) {
    const count = scanReferences(db, ROLES, options, noReferences);
    inventory[ROLES] = { columns: roleColumns, rows: count };
  }
  const stateColumns = tableColumns(db, PLUGIN_STATE);
  if (stateColumns !== undefined) {
    requireColumns(db, PLUGIN_STATE, ["source", "boundary"], false);
    const found = rows(db, `SELECT * FROM ${quote(PLUGIN_STATE)}`);
    const identityNeedles = needles(options);
    const oldNeedle = identityNeedles.find(
      (needle) => needle.kind === "oldPlugin",
    )!;
    const newNeedle = identityNeedles.find(
      (needle) => needle.kind === "newPlugin",
    )!;
    let oldRows = 0;
    let newRows = 0;
    for (const row of found) {
      for (const column of stateColumns) {
        for (const needle of identityNeedles) {
          const field = `${PLUGIN_STATE}.${column}`;
          if (
            (needle.kind === "oldThing" || needle.kind === "newThing") &&
            contains(row[column], needle, field)
          ) {
            throw new Error(`unexpected ${needle.label} reference at ${field}`);
          }
        }
      }
      const hasOld = stateColumns.some((column) =>
        contains(row[column], oldNeedle, `${PLUGIN_STATE}.${column}`),
      );
      const hasNew = stateColumns.some((column) =>
        contains(row[column], newNeedle, `${PLUGIN_STATE}.${column}`),
      );
      if (!hasOld && !hasNew) {
        continue;
      }
      if (hasOld && hasNew) {
        throw new Error(
          `mixed old and new plugin-state reference at ${PLUGIN_STATE}`,
        );
      }
      const plugin = hasOld ? OLD_PLUGIN : NEW_PLUGIN;
      if (!text(row.source, `${PLUGIN_STATE}.source`).includes(plugin)) {
        throw new Error(
          `unexpected plugin-state reference outside source at ${PLUGIN_STATE}`,
        );
      }
      if (hasOld) {
        oldRows += 1;
      } else {
        newRows += 1;
      }
      if (oldRows > 1 || newRows > 1) {
        throw new Error(`additional plugin-state identity at ${PLUGIN_STATE}`);
      }
    }
    inventory[PLUGIN_STATE] = { columns: stateColumns, rows: found.length };
  }
  return inventory;
}

function assertReferenceInventory(
  db: DatabaseSync,
  options: EvaluationOptions,
): Record<string, ReferenceTableReport> {
  scanReferences(db, THINGS, options, thingReferences(options));
  scanReferences(db, PLACES, options, placeReferences(options));
  scanReferences(db, KIND_FORMS, options, formReferences());
  scanReferences(db, "chord_documents", options, documentReferences(options));
  scanReferences(db, "chord_revisions", options, noReferences);
  scanReferences(db, "chord_tables", options, noReferences);
  assertNoPendingWrites(db, options);
  return optionalReferenceInventory(db, options);
}

function pairOf(
  content: SQLOutputValue | undefined,
  label: string,
): ThresholdPair {
  let stored: unknown;
  try {
    stored = JSON.parse(text(content, `${label} revision content`));
  } catch (error) {
    throw new Error(`${label} revision is not JSON`, { cause: error });
  }
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) {
    throw new Error(`${label} revision is not an object`);
  }
  const envelope = stored as Record<string, unknown>;
  if (Object.keys(envelope).sort().join(",") !== "value") {
    throw new Error(`${label} revision has unexpected envelope fields`);
  }
  const value = envelope.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} revision has no value object`);
  }
  const pair = value as Record<string, unknown>;
  if (Object.keys(pair).sort().join(",") !== "backgroundKiB,blockingKiB") {
    throw new Error(`${label} revision has unexpected threshold fields`);
  }
  const { backgroundKiB, blockingKiB } = pair;
  if (
    typeof backgroundKiB !== "number" ||
    !Number.isSafeInteger(backgroundKiB) ||
    backgroundKiB < 1 ||
    backgroundKiB > 1_048_576 ||
    typeof blockingKiB !== "number" ||
    !Number.isSafeInteger(blockingKiB) ||
    blockingKiB < 1 ||
    blockingKiB > 1_048_576 ||
    backgroundKiB >= blockingKiB
  ) {
    throw new Error(`${label} threshold pair is invalid`);
  }
  return { backgroundKiB, blockingKiB };
}

function exactlyOne(found: readonly Row[], label: string): Row {
  if (found.length !== 1) {
    throw new Error(`expected exactly one ${label}, found ${found.length}`);
  }
  return found[0]!;
}

function readThing(
  db: DatabaseSync,
  id: string,
  kind: string,
  plugin: string,
  label: string,
): Row {
  const thing = exactlyOne(
    rows(db, `SELECT * FROM ${quote(THINGS)} WHERE thing = ?`, id),
    `${label} thing`,
  );
  if (thing.kind !== kind || integer(thing.fixed, `${label} fixed`) !== 1) {
    throw new Error(
      `${label} thing kind or fixed value does not match the candidate`,
    );
  }
  if (integer(thing.archivedAt, `${label} thing archivedAt`) !== 0) {
    throw new Error(`${label} thing is archived`);
  }
  if (thing.madeByKey !== `plugin/${plugin}`) {
    throw new Error(`${label} thing maker does not match ${plugin}`);
  }
  let madeBy: unknown;
  try {
    madeBy = JSON.parse(text(thing.madeBy, `${label} madeBy`));
  } catch (error) {
    throw new Error(`${label} madeBy is not JSON`, { cause: error });
  }
  if (typeof madeBy !== "object" || madeBy === null || Array.isArray(madeBy)) {
    throw new Error(`${label} madeBy is not an object`);
  }
  const maker = madeBy as Record<string, unknown>;
  if (
    Object.keys(maker).sort().join(",") !== "kind,plugin" ||
    maker.kind !== "plugin" ||
    maker.plugin !== plugin
  ) {
    throw new Error(`${label} madeBy does not match ${plugin}`);
  }
  if (!text(thing.view, `${label} view`).includes(plugin)) {
    throw new Error(`${label} view does not match ${plugin}`);
  }
  if (text(thing.name, `${label} name`).length === 0) {
    throw new Error(`${label} display name is empty`);
  }
  return thing;
}

function readPlace(
  db: DatabaseSync,
  options: EvaluationOptions,
  id: string,
  kind: string,
  label: string,
): Row {
  const place = exactlyOne(
    rows(db, `SELECT * FROM ${quote(PLACES)} WHERE thing = ?`, id),
    `${label} place`,
  );
  if (
    place.workspace !== options.rootWorkspace ||
    place.kind !== kind ||
    integer(place.archivedAt, `${label} place archivedAt`) !== 0
  ) {
    throw new Error(`${label} place is not the expected active Root place`);
  }
  return place;
}

function readForm(
  db: DatabaseSync,
  kind: string,
  plugin: string,
  label: string,
): Row {
  const form = exactlyOne(
    rows(db, `SELECT * FROM ${quote(KIND_FORMS)} WHERE kind = ?`, kind),
    `${label} kind form`,
  );
  integer(form.version, `${label} form version`);
  text(form.fingerprint, `${label} form fingerprint`);
  integer(form.ticks$v, `${label} form ticks version`);
  integer(form.$v, `${label} form row version`);
  let ticks: unknown;
  try {
    ticks = JSON.parse(text(form.ticks, `${label} form ticks`));
  } catch (error) {
    throw new Error(`${label} form ticks are not JSON`, { cause: error });
  }
  if (!JSON.stringify(ticks).includes(plugin)) {
    throw new Error(
      `${label} form ticks do not contain the expected plugin identity`,
    );
  }
  return form;
}

function readChain(
  db: DatabaseSync,
  options: EvaluationOptions,
  label: "new" | "old",
): ChainState {
  const id = label === "old" ? options.oldThing : options.newThing;
  const kind = label === "old" ? OLD_KIND : NEW_KIND;
  const plugin = label === "old" ? OLD_PLUGIN : NEW_PLUGIN;
  const valueName = label === "old" ? OLD_VALUE : NEW_VALUE;
  const thing = readThing(db, id, kind, plugin, label);
  const place = readPlace(db, options, id, kind, label);
  const form = readForm(db, kind, plugin, label);
  const document = exactlyOne(
    rows(db, "SELECT * FROM chord_documents WHERE key = ?", id),
    `${label} document identity`,
  );
  const documentId = integer(document.id, `${label} document id`);
  if (
    document.owner !== valueName ||
    document.namespace !== "chord" ||
    document.kind !== valueName ||
    document.retired_at !== null
  ) {
    throw new Error(
      `${label} current document address or retirement state is unexpected`,
    );
  }
  const history = text(document.history, `${label} document history`);
  if (!HISTORIES.includes(history as HistoryMode)) {
    throw new Error(`${label} document has unsupported history: ${history}`);
  }
  if (integer(document.revision, `${label} document revision`) !== 2) {
    throw new Error(`${label} document must have revision 2`);
  }
  const version = integer(document.version, `${label} document version`);
  integer(document.created_at, `${label} document created_at`);
  text(document.fingerprint, `${label} document fingerprint`);
  if (document.meta !== null) {
    try {
      JSON.parse(text(document.meta, `${label} document meta`));
    } catch (error) {
      throw new Error(`${label} document meta is not JSON`, { cause: error });
    }
  }
  if (document.host !== null) {
    text(document.host, `${label} document host`);
  }
  const revisions = rows(
    db,
    "SELECT * FROM chord_revisions WHERE document_id = ? ORDER BY seq",
    documentId,
  );
  if (revisions.length !== 2) {
    throw new Error(
      `expected exactly two ${label} revisions, found ${revisions.length}`,
    );
  }
  const pairs = revisions.map((revision, index) => {
    integer(revision.seq, `${label} revision seq`);
    integer(revision.version, `${label} revision version`);
    if (revision.kind !== "base") {
      throw new Error(`${label} revision ${index + 1} is not a full base`);
    }
    return pairOf(revision.content, `${label} revision ${index + 1}`);
  });
  if (revisions[1]!.version !== version) {
    throw new Error(`${label} current base and document versions differ`);
  }
  return {
    document,
    documentId,
    form,
    history: history as HistoryMode,
    name: text(thing.name, `${label} name`),
    pair: pairs[1]!,
    place,
    revisions,
    thing,
    thingId: id,
  };
}

function readPlan(db: DatabaseSync, options: EvaluationOptions): Plan {
  assertOptions(options);
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    requireColumns(db, table, columns, true);
  }
  assertIntegrity(db, "store");
  const schemaRow = exactlyOne(
    rows(db, "SELECT * FROM chord_store_schema"),
    "chord schema row",
  );
  if (
    schemaRow.singleton !== 1 ||
    schemaRow.version !== SUPPORTED_CHORD_SCHEMA
  ) {
    throw new Error(
      `unsupported chord schema version: ${String(schemaRow.version)}`,
    );
  }
  exactlyOne(
    rows(db, "SELECT * FROM chord_meta WHERE singleton = 1"),
    "chord meta singleton",
  );
  const optionalReferences = assertReferenceInventory(db, options);
  const old = readChain(db, options, "old");
  const current = readChain(db, options, "new");
  if (old.documentId === current.documentId) {
    throw new Error("old and new document IDs must differ");
  }
  const differences: ("name" | "pair")[] = [];
  if (old.name !== current.name) {
    differences.push("name");
  }
  if (!samePair(old.pair, current.pair)) {
    differences.push("pair");
  }
  const chordTables = rows(db, "SELECT name FROM chord_tables").length;
  return {
    differences,
    inventory: {
      chordTables,
      documents: 2,
      kindForms: 2,
      optionalReferences,
      revisions: 4,
      things: 2,
    },
    new: current,
    old,
  };
}

function publicChain(chain: ChainState): ChainReport {
  return {
    documentId: chain.documentId,
    fixed: true,
    history: chain.history,
    name: chain.name,
    pair: chain.pair,
    revision: integer(chain.document.revision, "document revision"),
    revisionCount: 2,
    thing: chain.thingId,
  };
}

function publicPreflight(plan: Plan): PreflightReport {
  return {
    differences: plan.differences,
    inventory: plan.inventory,
    migrationAllowed: plan.differences.length === 0,
    new: publicChain(plan.new),
    old: publicChain(plan.old),
    referenceInventory: "explicit-allowlist",
    scope: "disposable-server-store-only",
    status: "preflight-ok",
  };
}

function requireEqualPlan(plan: Plan): void {
  if (plan.differences.length > 0) {
    throw new Error(
      `current fields differ: ${plan.differences.join(", ")}; equal values and names are required`,
    );
  }
}

export function preflightStore(options: EvaluationOptions): PreflightReport {
  assertOptions(options);
  const db = openReadOnly(options.store, "store");
  try {
    return publicPreflight(readPlan(db, options));
  } finally {
    db.close();
  }
}

function verifiedBackup(db: DatabaseSync, options: EvaluationOptions): Plan {
  return readPlan(db, options);
}

export function verifyBackup(options: BackupOptions): PreflightReport {
  assertOptions(options);
  distinctPaths([options.store, options.backup]);
  existingPath(options.store, "store");
  const db = openReadOnly(options.backup, "backup");
  try {
    return publicPreflight(verifiedBackup(db, options));
  } finally {
    db.close();
  }
}

export function verifyBackupPair(options: BackupOptions): PreflightReport {
  assertOptions(options);
  distinctPaths([options.store, options.backup]);
  const store = openReadOnly(options.store, "store");
  const backup = openReadOnly(options.backup, "backup");
  try {
    const storePlan = verifiedBackup(store, options);
    const backupPlan = verifiedBackup(backup, options);
    if (!isDeepStrictEqual(snapshot(store), snapshot(backup))) {
      throw new Error(
        "backup does not exactly match the reviewed source snapshot",
      );
    }
    if (
      !isDeepStrictEqual(
        publicPreflight(storePlan),
        publicPreflight(backupPlan),
      )
    ) {
      throw new Error("backup preflight does not match the source preflight");
    }
    return publicPreflight(storePlan);
  } finally {
    backup.close();
    store.close();
  }
}

export async function createBackup(
  options: BackupOptions,
): Promise<PreflightReport> {
  assertOptions(options);
  distinctPaths([options.store, options.backup]);
  const destination = resolve(options.backup);
  if (existsSync(destination)) {
    throw new Error(`backup already exists: ${destination}`);
  }
  const source = openReadOnly(options.store, "store");
  try {
    const plan = verifiedBackup(source, options);
    const before = snapshot(source);
    await sqliteBackup(source, destination);
    const restored = openReadOnly(destination, "backup");
    try {
      verifiedBackup(restored, options);
      assertIntegrity(restored, "backup");
      if (!isDeepStrictEqual(before, snapshot(restored))) {
        throw new Error("new backup does not match the source snapshot");
      }
    } finally {
      restored.close();
    }
    return publicPreflight(plan);
  } finally {
    source.close();
  }
}

function cloneSnapshot(before: Snapshot): {
  schema: Row[];
  tables: Record<string, Row[]>;
} {
  return {
    schema: before.schema.map((row) => ({ ...row })),
    tables: Object.fromEntries(
      Object.entries(before.tables).map(([table, found]) => [
        table,
        found.map((row) => ({ ...row })),
      ]),
    ),
  };
}

function retirementSequence(before: Snapshot, plan: Plan): number | null {
  if (plan.old.history === "none") {
    return null;
  }
  const meta = exactlyOne(
    before.tables.chord_meta ?? [],
    "chord meta singleton",
  );
  let floor = integer(meta.last_seq, "chord_meta.last_seq");
  for (const revision of before.tables.chord_revisions ?? []) {
    floor = Math.max(floor, integer(revision.seq, "revision seq"));
  }
  for (const document of before.tables.chord_documents ?? []) {
    floor = Math.max(
      floor,
      integer(document.created_at, "document created_at"),
    );
    if (document.retired_at !== null) {
      floor = Math.max(
        floor,
        integer(document.retired_at, "document retired_at"),
      );
    }
  }
  const sequence = floor + 1;
  if (!Number.isSafeInteger(sequence)) {
    throw new Error("revision sequence exhausted");
  }
  return sequence;
}

function expectedAfter(
  before: Snapshot,
  plan: Plan,
  sequence: number | null,
): Snapshot {
  const expected = cloneSnapshot(before);
  expected.tables[THINGS] = (expected.tables[THINGS] ?? []).filter(
    (row) => row.thing !== plan.old.thingId,
  );
  expected.tables[PLACES] = (expected.tables[PLACES] ?? []).filter(
    (row) => row.thing !== plan.old.thingId,
  );
  expected.tables[KIND_FORMS] = (expected.tables[KIND_FORMS] ?? []).filter(
    (row) => row.kind !== OLD_KIND,
  );
  expected.tables.chord_documents = (expected.tables.chord_documents ?? [])
    .filter(
      (row) => plan.old.history !== "none" || row.id !== plan.old.documentId,
    )
    .map((row) =>
      row.id === plan.old.documentId && sequence !== null
        ? { ...row, retired_at: sequence }
        : row,
    );
  expected.tables.chord_revisions = (
    expected.tables.chord_revisions ?? []
  ).filter(
    (row) =>
      plan.old.history === "rewindable" ||
      row.document_id !== plan.old.documentId,
  );
  if (sequence !== null) {
    expected.tables.chord_meta = (expected.tables.chord_meta ?? []).map(
      (row) => (row.singleton === 1 ? { ...row, last_seq: sequence } : row),
    );
  }
  for (const table of [
    THINGS,
    PLACES,
    KIND_FORMS,
    "chord_documents",
    "chord_revisions",
    "chord_meta",
  ]) {
    expected.tables[table] = (expected.tables[table] ?? []).sort(byJson);
  }
  return expected;
}

function deleteExact(
  db: DatabaseSync,
  sql: string,
  params: SQLOutputValue[],
  label: string,
): void {
  if (db.prepare(sql).run(...params).changes !== 1) {
    throw new Error(`expected to change exactly one ${label}`);
  }
}

function applyMigration(
  db: DatabaseSync,
  plan: Plan,
  sequence: number | null,
): void {
  const oldId = plan.old.documentId;
  if (plan.old.history === "none") {
    const removed = db
      .prepare("DELETE FROM chord_revisions WHERE document_id = ?")
      .run(oldId).changes;
    if (removed !== 2) {
      throw new Error(
        "expected to delete exactly two old none-history revisions",
      );
    }
    deleteExact(
      db,
      "DELETE FROM chord_documents WHERE id = ? AND revision = 2 AND retired_at IS NULL",
      [oldId],
      "old none-history document",
    );
  } else {
    deleteExact(
      db,
      "UPDATE chord_documents SET retired_at = ? WHERE id = ? AND revision = 2 AND retired_at IS NULL",
      [sequence, oldId],
      "old document retirement",
    );
    if (plan.old.history === "latest") {
      const removed = db
        .prepare("DELETE FROM chord_revisions WHERE document_id = ?")
        .run(oldId).changes;
      if (removed !== 2) {
        throw new Error(
          "expected to delete exactly two old latest-history revisions",
        );
      }
    }
  }
  deleteExact(
    db,
    `DELETE FROM ${quote(PLACES)} WHERE thing = ? AND workspace = ? AND kind = ?`,
    [plan.old.thingId, plan.old.place.workspace!, OLD_KIND],
    "old Root place",
  );
  deleteExact(
    db,
    `DELETE FROM ${quote(THINGS)} WHERE thing = ? AND kind = ? AND fixed = 1`,
    [plan.old.thingId, OLD_KIND],
    "old fixed thing",
  );
  deleteExact(
    db,
    `DELETE FROM ${quote(KIND_FORMS)} WHERE kind = ?`,
    [OLD_KIND],
    "old kind form",
  );
  if (sequence !== null) {
    deleteExact(
      db,
      "UPDATE chord_meta SET last_seq = ? WHERE singleton = 1",
      [sequence],
      "chord meta sequence",
    );
  }
}

export function migrateStore(options: BackupOptions): {
  readonly history: HistoryMode;
  readonly newThing: string;
  readonly oldDocument: "deleted" | "retired";
  readonly oldThing: string;
  readonly retirementSeq: number | null;
  readonly status: "evaluated-copy";
} {
  assertOptions(options);
  distinctPaths([options.store, options.backup]);
  const preliminary = verifyBackupPair(options);
  if (!preliminary.migrationAllowed) {
    throw new Error(
      `current fields differ: ${preliminary.differences.join(", ")}`,
    );
  }
  const backup = openReadOnly(options.backup, "backup");
  const db = new DatabaseSync(existingPath(options.store, "store"));
  let before: Snapshot | undefined;
  let backupBefore: Snapshot | undefined;
  let transaction = false;
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("BEGIN IMMEDIATE;");
    transaction = true;
    before = snapshot(db);
    backupBefore = snapshot(backup);
    const plan = readPlan(db, options);
    verifiedBackup(backup, options);
    requireEqualPlan(plan);
    if (!isDeepStrictEqual(before, backupBefore)) {
      throw new Error(
        "backup does not match the source inside the migration transaction",
      );
    }
    const sequence = retirementSequence(before, plan);
    applyMigration(db, plan, sequence);
    assertNoPendingWrites(db, options);
    assertIntegrity(db, "migrated copy");
    const after = snapshot(db);
    if (!isDeepStrictEqual(after, expectedAfter(before, plan, sequence))) {
      throw new Error(
        "migration changed rows outside the reviewed fixed-row policy",
      );
    }
    if (!isDeepStrictEqual(snapshot(backup), backupBefore)) {
      throw new Error("backup changed during migration");
    }
    db.exec("COMMIT;");
    transaction = false;
    return {
      history: plan.old.history,
      newThing: plan.new.thingId,
      oldDocument: plan.old.history === "none" ? "deleted" : "retired",
      oldThing: plan.old.thingId,
      retirementSeq: sequence,
      status: "evaluated-copy",
    };
  } catch (error) {
    if (transaction) {
      try {
        db.exec("ROLLBACK;");
      } catch (rollbackError) {
        throw new Error("migration rollback failed", {
          cause: rollbackError ?? error,
        });
      }
    }
    if (before !== undefined && !isDeepStrictEqual(snapshot(db), before)) {
      throw new Error("full-snapshot rollback verification failed", {
        cause: error,
      });
    }
    if (
      backupBefore !== undefined &&
      !isDeepStrictEqual(snapshot(backup), backupBefore)
    ) {
      throw new Error("backup changed during failed migration", {
        cause: error,
      });
    }
    throw error;
  } finally {
    db.close();
    backup.close();
  }
}

export function postflightStore(options: BackupOptions): {
  readonly history: HistoryMode;
  readonly integrity: "ok";
  readonly newThing: string;
  readonly oldDocument: "deleted" | "retired";
  readonly relevantOutboxRows: 0;
  readonly status: "postflight-ok";
} {
  assertOptions(options);
  distinctPaths([options.store, options.backup]);
  const store = openReadOnly(options.store, "store");
  const backup = openReadOnly(options.backup, "backup");
  try {
    const before = snapshot(backup);
    const plan = verifiedBackup(backup, options);
    requireEqualPlan(plan);
    const sequence = retirementSequence(before, plan);
    assertIntegrity(store, "postflight store");
    assertReferenceInventory(store, options);
    const after = snapshot(store);
    if (!isDeepStrictEqual(after, expectedAfter(before, plan, sequence))) {
      throw new Error(
        "postflight state differs from the backup and documented history policy",
      );
    }
    if (
      one(
        store,
        `SELECT thing FROM ${quote(THINGS)} WHERE thing = ?`,
        options.oldThing,
      )
    ) {
      throw new Error("old thing remains after migration");
    }
    if (
      one(
        store,
        `SELECT thing FROM ${quote(PLACES)} WHERE thing = ?`,
        options.oldThing,
      )
    ) {
      throw new Error("old place remains after migration");
    }
    if (
      one(
        store,
        `SELECT kind FROM ${quote(KIND_FORMS)} WHERE kind = ?`,
        OLD_KIND,
      )
    ) {
      throw new Error("old kind form remains after migration");
    }
    const oldDocument = one(
      store,
      "SELECT retired_at FROM chord_documents WHERE id = ?",
      plan.old.documentId,
    );
    const oldRevisions = rows(
      store,
      "SELECT seq FROM chord_revisions WHERE document_id = ?",
      plan.old.documentId,
    );
    if (
      plan.old.history === "none" &&
      (oldDocument !== undefined || oldRevisions.length !== 0)
    ) {
      throw new Error("old none-history document was not deleted");
    }
    if (plan.old.history !== "none") {
      if (oldDocument?.retired_at !== sequence) {
        throw new Error("old document retirement does not match policy");
      }
      const expectedRevisions = plan.old.history === "rewindable" ? 2 : 0;
      if (oldRevisions.length !== expectedRevisions) {
        throw new Error("old revision count does not match policy");
      }
    }
    return {
      history: plan.old.history,
      integrity: "ok",
      newThing: options.newThing,
      oldDocument: plan.old.history === "none" ? "deleted" : "retired",
      relevantOutboxRows: 0,
      status: "postflight-ok",
    };
  } finally {
    backup.close();
    store.close();
  }
}

export async function restoreCopy(options: RestoreOptions): Promise<{
  readonly scope: "disposable-server-store-only";
  readonly status: "restore-copy-verified";
}> {
  assertOptions(options);
  distinctPaths([options.store, options.backup, options.restored]);
  existingPath(options.store, "store");
  const destination = resolve(options.restored);
  if (existsSync(destination)) {
    throw new Error(`restored copy already exists: ${destination}`);
  }
  const store = openReadOnly(options.store, "store");
  const backup = openReadOnly(options.backup, "backup");
  try {
    assertIntegrity(store, "store");
    const plan = verifiedBackup(backup, options);
    requireEqualPlan(plan);
    const before = snapshot(backup);
    await sqliteBackup(backup, destination);
    const restored = openReadOnly(destination, "restored copy");
    try {
      verifiedBackup(restored, options);
      assertIntegrity(restored, "restored copy");
      if (!isDeepStrictEqual(before, snapshot(restored))) {
        throw new Error("restored copy does not match the verified backup");
      }
    } finally {
      restored.close();
    }
  } finally {
    backup.close();
    store.close();
  }
  return {
    scope: "disposable-server-store-only",
    status: "restore-copy-verified",
  };
}

const USAGE = `usage:
  node docs/evaluate-fixed-row-removal.ts COMMAND --store COPY --old-thing OLD --new-thing NEW
    --root-workspace ROOT --disposable-copy [--backup BACKUP] [--restored RESTORED]
  COMMAND is preflight, backup, verify-backup, verify-backup-pair, migrate, postflight, or restore.
  preflight omits --backup. restore requires --backup and --restored. Other commands require --backup.`;

export function parseCommandLine(args: readonly string[]): CliRequest {
  const [command, ...rest] = args;
  const commands = [
    "preflight",
    "backup",
    "verify-backup",
    "verify-backup-pair",
    "migrate",
    "postflight",
    "restore",
  ];
  if (command === undefined || !commands.includes(command)) {
    throw new Error(USAGE);
  }
  const values = new Map<string, string>();
  let disposableCopy = false;
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index]!;
    if (argument === "--disposable-copy") {
      if (disposableCopy) {
        throw new Error("duplicate --disposable-copy");
      }
      disposableCopy = true;
      continue;
    }
    const names: Readonly<Record<string, string>> = {
      "--store": "store",
      "--old-thing": "oldThing",
      "--new-thing": "newThing",
      "--root-workspace": "rootWorkspace",
      "--backup": "backup",
      "--restored": "restored",
    };
    const name = names[argument];
    const value = rest[index + 1];
    if (name === undefined || value === undefined || value.startsWith("--")) {
      throw new Error(USAGE);
    }
    if (values.has(name)) {
      throw new Error(`duplicate ${argument}`);
    }
    values.set(name, value);
    index += 1;
  }
  const required = ["store", "oldThing", "newThing", "rootWorkspace"];
  if (!disposableCopy || required.some((name) => !values.has(name))) {
    throw new Error(USAGE);
  }
  const base: EvaluationOptions = {
    disposableCopy,
    newThing: values.get("newThing")!,
    oldThing: values.get("oldThing")!,
    rootWorkspace: values.get("rootWorkspace")!,
    store: values.get("store")!,
  };
  if (command === "preflight") {
    if (values.has("backup") || values.has("restored")) {
      throw new Error(USAGE);
    }
    return { command, options: base };
  }
  if (!values.has("backup")) {
    throw new Error(USAGE);
  }
  const backupOptions: BackupOptions = {
    ...base,
    backup: values.get("backup")!,
  };
  if (command === "restore") {
    if (!values.has("restored")) {
      throw new Error(USAGE);
    }
    return {
      command,
      options: { ...backupOptions, restored: values.get("restored")! },
    };
  }
  if (values.has("restored")) {
    throw new Error(USAGE);
  }
  return {
    command: command as
      | "backup"
      | "verify-backup"
      | "verify-backup-pair"
      | "migrate"
      | "postflight",
    options: backupOptions,
  };
}

async function main(): Promise<void> {
  const request = parseCommandLine(process.argv.slice(2));
  let result: unknown;
  if (request.command === "preflight") {
    result = preflightStore(request.options);
  } else if (request.command === "backup") {
    result = await createBackup(request.options);
  } else if (request.command === "verify-backup") {
    result = verifyBackup(request.options);
  } else if (request.command === "verify-backup-pair") {
    result = verifyBackupPair(request.options);
  } else if (request.command === "migrate") {
    result = migrateStore(request.options);
  } else if (request.command === "postflight") {
    result = postflightStore(request.options);
  } else if (request.command === "restore") {
    result = await restoreCopy(request.options);
  } else {
    throw new Error(USAGE);
  }
  console.log(JSON.stringify(result));
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main();
}
