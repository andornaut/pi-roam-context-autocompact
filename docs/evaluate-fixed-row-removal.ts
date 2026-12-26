// Evaluation-only fixed-row internal removal for operator-supplied disposable SQLite copies.
// Reads are limited to targeted rows, explicit columns, and reviewed metadata. This is not a public Context tool.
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
const RUNGS = ["viewer", "participant", "editor", "admin"] as const;
const SUPPORTED_CHORD_SCHEMA = 4;

const THING_COLUMNS = [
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
] as const;
const PLACE_COLUMNS = [
  "thing",
  "workspace",
  "kind",
  "archivedAt",
  "$v",
] as const;
const FORM_COLUMNS = [
  "kind",
  "version",
  "fingerprint",
  "ticks",
  "ticks$v",
  "$v",
] as const;
const DOCUMENT_COLUMNS = [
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
] as const;
const REVISION_COLUMNS = [
  "document_id",
  "seq",
  "kind",
  "version",
  "content",
] as const;
const ROLE_COLUMNS = [
  "at",
  "partyKey",
  "party",
  "party$v",
  "role",
  "extras",
  "extras$v",
  "source",
  "source$v",
  "sourceKey",
  "by",
  "by$v",
  "byKey",
  "archivedAt",
  "$v",
] as const;
const ROLE_REFERENCE_COLUMNS = [
  "at",
  "partyKey",
  "sourceKey",
  "byKey",
] as const;
const PLUGIN_STATE_COLUMNS = [
  "source",
  "layer",
  "request",
  "revision",
  "runningRequest",
  "runningKind",
  "runningNpmName",
  "runningVersion",
  "runningUrl",
  "runningRefKind",
  "runningRefName",
  "runningCommit",
  "runningPath",
  "copy",
  "targetKind",
  "targetNpmName",
  "targetVersion",
  "targetUrl",
  "targetRefKind",
  "targetRefName",
  "targetCommit",
  "targetPath",
  "targetCopy",
  "pending",
  "pendingWhy",
  "failedRequest",
  "failedWhy",
  "publishedAt",
  "boundary",
  "boundary$v",
  "$v",
] as const;
const PLUGIN_STATE_REFERENCE_COLUMNS = ["source", "boundary"] as const;
const PLUGIN_STATE_PLUGIN_REFERENCE_COLUMNS = ["boundary"] as const;
const MUTATED_TABLES = [
  "chord_documents",
  "chord_revisions",
  "chord_meta",
  THINGS,
  PLACES,
  KIND_FORMS,
] as const;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  chord_documents: DOCUMENT_COLUMNS,
  chord_meta: ["singleton", "last_seq", "next_id", "outbox", "outbox_floor"],
  chord_outbox: ["seq", "format", "next_id", "writes"],
  chord_revisions: REVISION_COLUMNS,
  chord_store_schema: ["singleton", "version"],
  chord_tables: ["name", "definition"],
  [KIND_FORMS]: FORM_COLUMNS,
  [PLACES]: PLACE_COLUMNS,
  [THINGS]: THING_COLUMNS,
};
const OPTIONAL_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  [PLUGIN_STATE]: PLUGIN_STATE_COLUMNS,
  [ROLES]: ROLE_COLUMNS,
};
const REVIEWED_TABLES = [
  ...Object.keys(REQUIRED_COLUMNS),
  ...Object.keys(OPTIONAL_COLUMNS),
];

type Row = Record<string, SQLOutputValue>;
type ReviewedSnapshot = {
  readonly chordMeta: readonly Row[];
  readonly chordSchema: readonly Row[];
  readonly chordTableReferences: readonly Row[];
  readonly columns: Readonly<Record<string, readonly string[]>>;
  readonly documents: readonly Row[];
  readonly kindForms: readonly Row[];
  readonly outboxReferences: readonly Row[];
  readonly places: readonly Row[];
  readonly pluginStateSources: readonly Row[];
  readonly revisions: readonly Row[];
  readonly roleReferences: readonly Row[];
  readonly schema: readonly Row[];
  readonly things: readonly Row[];
};
type MutableReviewedSnapshot = {
  -readonly [
    Key in keyof ReviewedSnapshot
  ]: ReviewedSnapshot[Key] extends readonly Row[]
    ? Row[]
    : ReviewedSnapshot[Key];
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
  readonly reviewedRows: number;
};
export type PreflightReport = {
  readonly comparison: "reviewed-logical-snapshot";
  readonly differences: readonly ("name" | "pair")[];
  readonly inventory: {
    readonly chordTableReferences: number;
    readonly documents: number;
    readonly kindForms: number;
    readonly optionalReferences: Readonly<Record<string, ReferenceTableReport>>;
    readonly revisions: number;
    readonly things: number;
  };
  readonly migrationAllowed: boolean;
  readonly new: ChainReport;
  readonly old: ChainReport;
  readonly referenceInventory: "targeted-column-allowlist";
  readonly scope: "disposable-server-store-only";
  readonly status: "preflight-ok";
};
type Needle = {
  readonly identity: string;
  readonly kind: "newPlugin" | "newThing" | "oldPlugin" | "oldThing";
  readonly label: string;
};
type Phase = "after" | "before";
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
  readonly reviewed: ReviewedSnapshot;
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
const columnList = (columns: readonly string[]): string =>
  columns.map(quote).join(", ");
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
const selectRows = (
  db: DatabaseSync,
  table: string,
  columns: readonly string[],
  clause = "",
  params: readonly SQLOutputValue[] = [],
): Row[] =>
  rows(
    db,
    `SELECT ${columnList(columns)} FROM ${quote(table)}${clause === "" ? "" : ` ${clause}`}`,
    ...params,
  );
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
const like = (value: string): string => {
  if (/[%_]/.test(value)) {
    throw new Error("LIKE identity contains an unescaped wildcard");
  }
  return `%${value}%`;
};
const placeholders = (values: readonly unknown[]): string =>
  values.map(() => "?").join(", ");

function assertUuid(value: string, label: string): void {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new Error(`${label} must be a canonical UUID`);
  }
}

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
  assertUuid(options.oldThing, "old thing ID");
  assertUuid(options.newThing, "new thing ID");
  assertUuid(options.rootWorkspace, "Root workspace ID");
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

function tableColumns(db: DatabaseSync, table: string): string[] {
  return rows(db, `PRAGMA table_info(${quote(table)})`).map((column) =>
    text(column.name, `${table} column name`),
  );
}

function requireColumns(
  db: DatabaseSync,
  table: string,
  required: readonly string[],
): string[] {
  const names = tableColumns(db, table);
  if (names.length === 0) {
    throw new Error(`missing required table: ${table}`);
  }
  const expected = new Set(required);
  const actual = new Set(names);
  const missing = required.filter((name) => !actual.has(name));
  const unexpected = names.filter((name) => !expected.has(name));
  if (
    missing.length > 0 ||
    unexpected.length > 0 ||
    names.length !== required.length
  ) {
    throw new Error(
      `${table}: schema mismatch; missing=${missing.join(",") || "none"}; ` +
        `unexpected=${unexpected.join(",") || "none"}`,
    );
  }
  return names;
}

function assertNoMutationTriggers(db: DatabaseSync): void {
  const triggers = selectRows(
    db,
    "sqlite_master",
    ["name", "tbl_name"],
    `WHERE type = 'trigger' AND tbl_name IN (${placeholders(MUTATED_TABLES)})`,
    MUTATED_TABLES,
  );
  if (triggers.length > 0) {
    throw new Error(
      `unsupported trigger on mutated table: ${text(triggers[0]!.tbl_name, "trigger table")}`,
    );
  }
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

function needles(options: EvaluationOptions): readonly Needle[] {
  return [
    { identity: options.oldThing, kind: "oldThing", label: "old thing ID" },
    { identity: options.newThing, kind: "newThing", label: "new thing ID" },
    { identity: OLD_PLUGIN, kind: "oldPlugin", label: "old plugin identity" },
    { identity: NEW_PLUGIN, kind: "newPlugin", label: "new plugin identity" },
  ];
}

function matchingRows(
  db: DatabaseSync,
  table: string,
  selected: readonly string[],
  scanned: readonly string[],
  needle: Needle,
): Row[] {
  const where = scanned
    .map((column) => `CAST(${quote(column)} AS TEXT) LIKE ?`)
    .join(" OR ");
  return selectRows(
    db,
    table,
    selected,
    `WHERE ${where}`,
    scanned.map(() => like(needle.identity)),
  );
}

function assertIdentityReferences(
  db: DatabaseSync,
  options: EvaluationOptions,
  phase: Phase,
): void {
  for (const needle of needles(options)) {
    for (const row of matchingRows(
      db,
      THINGS,
      ["thing", "kind", "madeByKey"],
      ["thing", "kind", "madeByKey", "view"],
      needle,
    )) {
      const oldNeedle =
        needle.kind === "oldThing" || needle.kind === "oldPlugin";
      const allowed = phase === "before" || !oldNeedle;
      const expected =
        needle.kind === "oldThing" || needle.kind === "oldPlugin"
          ? options.oldThing
          : options.newThing;
      if (!allowed || row.thing !== expected) {
        throw new Error(`unexpected ${needle.label} reference at ${THINGS}`);
      }
    }
    for (const row of matchingRows(
      db,
      PLACES,
      ["thing", "workspace", "kind"],
      ["thing", "kind"],
      needle,
    )) {
      const oldNeedle =
        needle.kind === "oldThing" || needle.kind === "oldPlugin";
      const allowed = phase === "before" || !oldNeedle;
      const expected =
        needle.kind === "oldThing" || needle.kind === "oldPlugin"
          ? options.oldThing
          : options.newThing;
      if (!allowed || row.thing !== expected) {
        throw new Error(`unexpected ${needle.label} reference at ${PLACES}`);
      }
    }
    for (const row of matchingRows(
      db,
      KIND_FORMS,
      ["kind"],
      ["kind", "fingerprint", "ticks"],
      needle,
    )) {
      const oldNeedle =
        needle.kind === "oldThing" || needle.kind === "oldPlugin";
      const expected = oldNeedle ? OLD_KIND : NEW_KIND;
      const allowed =
        (phase === "before" || !oldNeedle) &&
        needle.kind !== "oldThing" &&
        needle.kind !== "newThing" &&
        row.kind === expected;
      if (!allowed) {
        throw new Error(
          `unexpected ${needle.label} reference at ${KIND_FORMS}`,
        );
      }
    }
    for (const row of matchingRows(
      db,
      "chord_documents",
      ["id", "owner", "namespace", "kind", "key", "retired_at"],
      ["owner", "namespace", "kind", "key"],
      needle,
    )) {
      const oldNeedle =
        needle.kind === "oldThing" || needle.kind === "oldPlugin";
      const expectedThing = oldNeedle ? options.oldThing : options.newThing;
      const expectedValue = oldNeedle ? OLD_VALUE : NEW_VALUE;
      const retirementMatches =
        phase === "before"
          ? oldNeedle
            ? row.retired_at === null
            : row.retired_at === null
          : oldNeedle
            ? row.retired_at !== null
            : row.retired_at === null;
      if (
        row.key !== expectedThing ||
        row.owner !== expectedValue ||
        row.kind !== expectedValue ||
        !retirementMatches
      ) {
        throw new Error(
          `unexpected ${needle.label} reference at chord_documents`,
        );
      }
    }
  }
}

function boundaryPlugins(
  value: SQLOutputValue | undefined,
  label: string,
): readonly string[] {
  if (value === null) {
    return [];
  }
  let stored: unknown;
  try {
    stored = JSON.parse(text(value, label));
  } catch (error) {
    throw new Error(`${label} is not JSON`, { cause: error });
  }
  if (!Array.isArray(stored)) {
    throw new Error(`${label} is not an array`);
  }
  return stored.map((entry, index) => {
    const boundary = exactObject(
      entry,
      ["plugin", "version"],
      `${label}[${index}]`,
    );
    if (
      typeof boundary.plugin !== "string" ||
      typeof boundary.version !== "string"
    ) {
      throw new Error(`${label}[${index}] has invalid plugin or version`);
    }
    return boundary.plugin;
  });
}

function readReferenceMetadata(
  db: DatabaseSync,
  options: EvaluationOptions,
  columns: Readonly<Record<string, readonly string[]>>,
): Pick<
  ReviewedSnapshot,
  | "chordTableReferences"
  | "outboxReferences"
  | "pluginStateSources"
  | "roleReferences"
> {
  for (const needle of needles(options)) {
    const chordTable = matchingRows(
      db,
      "chord_tables",
      ["name"],
      ["name", "definition"],
      needle,
    )[0];
    if (chordTable !== undefined) {
      throw new Error(`unexpected ${needle.label} reference at chord_tables`);
    }
    const pending = one(
      db,
      "SELECT seq FROM chord_outbox WHERE CAST(writes AS TEXT) LIKE ? LIMIT 1",
      like(needle.identity),
    );
    if (pending !== undefined) {
      throw new Error(
        `pending ${needle.label} write at seq ${String(pending.seq)}`,
      );
    }
    if (columns[ROLES] !== undefined) {
      const role = matchingRows(
        db,
        ROLES,
        ["at", "partyKey"],
        ROLE_REFERENCE_COLUMNS,
        needle,
      )[0];
      if (role !== undefined) {
        throw new Error(`unexpected ${needle.label} reference at ${ROLES}`);
      }
    }
  }

  const pluginStateSources: Row[] = [];
  if (columns[PLUGIN_STATE] !== undefined) {
    const matches = new Map<string, { new: boolean; old: boolean }>();
    for (const needle of needles(options)) {
      const thingNeedle =
        needle.kind === "oldThing" || needle.kind === "newThing";
      const found = matchingRows(
        db,
        PLUGIN_STATE,
        thingNeedle ? ["source"] : ["source", "boundary"],
        thingNeedle
          ? PLUGIN_STATE_REFERENCE_COLUMNS
          : PLUGIN_STATE_PLUGIN_REFERENCE_COLUMNS,
        needle,
      );
      if (thingNeedle) {
        if (found.length > 0) {
          throw new Error(
            `unexpected ${needle.label} reference at ${PLUGIN_STATE}`,
          );
        }
        continue;
      }
      for (const row of found) {
        const source = text(row.source, `${PLUGIN_STATE}.source`);
        const plugins = boundaryPlugins(
          row.boundary,
          `${PLUGIN_STATE}.boundary`,
        );
        const old = plugins.includes(OLD_PLUGIN);
        const currentNew = plugins.includes(NEW_PLUGIN);
        if (old && currentNew) {
          throw new Error(
            `mixed old and new plugin-state reference at ${PLUGIN_STATE}`,
          );
        }
        if (!old && !currentNew) {
          throw new Error(
            `unexpected ${needle.label} reference at ${PLUGIN_STATE}`,
          );
        }
        const current = matches.get(source) ?? { new: false, old: false };
        if (old) {
          current.old = true;
        }
        if (currentNew) {
          current.new = true;
        }
        matches.set(source, current);
      }
    }
    let oldRows = 0;
    let newRows = 0;
    for (const [source, match] of matches) {
      if (match.old && match.new) {
        throw new Error(
          `mixed old and new plugin-state reference at ${PLUGIN_STATE}`,
        );
      }
      if (match.old) {
        oldRows += 1;
      } else {
        newRows += 1;
      }
      if (oldRows > 1 || newRows > 1) {
        throw new Error(`additional plugin-state identity at ${PLUGIN_STATE}`);
      }
      pluginStateSources.push({ source });
    }
    pluginStateSources.sort(byJson);
  }
  return {
    chordTableReferences: [],
    outboxReferences: [],
    pluginStateSources,
    roleReferences: [],
  };
}

function documentAddress(
  options: EvaluationOptions,
  alias = "",
): { readonly sql: string; readonly params: SQLOutputValue[] } {
  const columns = ["owner", "namespace", "kind", "key"] as const;
  const addresses = [
    [OLD_VALUE, "chord", OLD_VALUE, options.oldThing],
    [NEW_VALUE, "chord", NEW_VALUE, options.newThing],
  ] as const;
  const sql = addresses
    .map(
      () =>
        `(${columns
          .map((column) => `${alias}${quote(column)} = ?`)
          .join(" AND ")})`,
    )
    .join(" OR ");
  return {
    sql: `(${sql})`,
    params: addresses.flatMap((address) => [...address]),
  };
}

function readReviewedSnapshot(
  db: DatabaseSync,
  options: EvaluationOptions,
  documentIds?: readonly number[],
): ReviewedSnapshot {
  assertNoMutationTriggers(db);
  const columns: Record<string, readonly string[]> = {};
  for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
    columns[table] = requireColumns(db, table, required);
  }
  for (const [table, required] of Object.entries(OPTIONAL_COLUMNS)) {
    if (tableColumns(db, table).length > 0) {
      columns[table] = requireColumns(db, table, required);
    }
  }
  const identities = [options.oldThing, options.newThing];
  const things = selectRows(
    db,
    THINGS,
    THING_COLUMNS,
    `WHERE thing IN (${placeholders(identities)}) ORDER BY thing`,
    identities,
  );
  const places = selectRows(
    db,
    PLACES,
    PLACE_COLUMNS,
    `WHERE thing IN (${placeholders(identities)}) ORDER BY thing`,
    identities,
  );
  const kindForms = selectRows(
    db,
    KIND_FORMS,
    FORM_COLUMNS,
    `WHERE kind IN (${placeholders([OLD_KIND, NEW_KIND])}) ORDER BY kind`,
    [OLD_KIND, NEW_KIND],
  );
  const address = documentAddress(options);
  const documents = selectRows(
    db,
    "chord_documents",
    DOCUMENT_COLUMNS,
    `WHERE ${address.sql} ORDER BY key, created_at, id`,
    address.params,
  );
  const ids =
    documentIds ??
    documents.map((document) => integer(document.id, "document id"));
  const revisionAddress = documentAddress(options, "d.");
  const revisions =
    ids.length === 0
      ? []
      : selectRows(
          db,
          "chord_revisions",
          REVISION_COLUMNS,
          `WHERE document_id IN (SELECT d.id FROM chord_documents AS d WHERE ${revisionAddress.sql}) ` +
            `AND document_id IN (${placeholders(ids)}) ORDER BY document_id, seq`,
          [...revisionAddress.params, ...ids],
        );
  const metadata = readReferenceMetadata(db, options, columns);
  return {
    chordMeta: selectRows(
      db,
      "chord_meta",
      REQUIRED_COLUMNS.chord_meta,
      "WHERE singleton = 1",
    ),
    chordSchema: selectRows(
      db,
      "chord_store_schema",
      REQUIRED_COLUMNS.chord_store_schema,
    ),
    chordTableReferences: metadata.chordTableReferences,
    columns,
    documents,
    kindForms,
    outboxReferences: metadata.outboxReferences,
    places,
    pluginStateSources: metadata.pluginStateSources,
    revisions,
    roleReferences: metadata.roleReferences,
    schema: selectRows(
      db,
      "sqlite_master",
      ["type", "name", "tbl_name", "sql"],
      `WHERE tbl_name IN (${placeholders(REVIEWED_TABLES)}) ORDER BY type, name`,
      REVIEWED_TABLES,
    ),
    things,
  };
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
  const envelope = exactObject(stored, ["value"], `${label} revision envelope`);
  const pair = exactObject(
    envelope.value,
    ["backgroundKiB", "blockingKiB"],
    `${label} threshold pair`,
  );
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

function exactObject(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} is not an object`);
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(`${label} has unexpected fields`);
  }
  return record;
}

function exactInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${label} is not a safe integer`);
  }
  return value;
}

function validatePartyReach(value: unknown, label: string): void {
  const reach = exactObject(value, ["rung", "roles"], label);
  if (
    typeof reach.rung !== "string" ||
    !RUNGS.includes(reach.rung as (typeof RUNGS)[number])
  ) {
    throw new Error(`${label}.rung is invalid`);
  }
  if (
    !Array.isArray(reach.roles) ||
    reach.roles.some((role) => typeof role !== "string")
  ) {
    throw new Error(`${label}.roles is invalid`);
  }
}

function validateReach(value: unknown, label: string): void {
  const reach = exactObject(value, ["people", "agents"], label);
  validatePartyReach(reach.people, `${label}.people`);
  validatePartyReach(reach.agents, `${label}.agents`);
}

function validateRecordedTicks(value: unknown, label: string): void {
  const recorded = exactObject(
    value,
    ["version", "ticks", "override", "placeAtLeast"],
    label,
  );
  if (exactInteger(recorded.version, `${label}.version`) !== 1) {
    throw new Error(`${label}.version is unsupported`);
  }
  if (typeof recorded.override !== "boolean") {
    throw new Error(`${label}.override is not boolean`);
  }
  if (recorded.placeAtLeast !== null) {
    const place = exactObject(
      recorded.placeAtLeast,
      ["people", "agents"],
      `${label}.placeAtLeast`,
    );
    for (const party of ["people", "agents"] as const) {
      if (
        typeof place[party] !== "string" ||
        !RUNGS.includes(place[party] as (typeof RUNGS)[number])
      ) {
        throw new Error(`${label}.placeAtLeast.${party} is invalid`);
      }
    }
  }
  if (!Array.isArray(recorded.ticks)) {
    throw new Error(`${label}.ticks is not an array`);
  }
  for (const [index, value] of recorded.ticks.entries()) {
    const tickLabel = `${label}.ticks[${index}]`;
    const tick = exactObject(
      value,
      ["name", "for", "atLeast", "here", "gives"],
      tickLabel,
    );
    if (typeof tick.name !== "string" || tick.name.length === 0) {
      throw new Error(`${tickLabel}.name is invalid`);
    }
    if (tick.for !== "agents" && tick.for !== "people" && tick.for !== "all") {
      throw new Error(`${tickLabel}.for is invalid`);
    }
    if (typeof tick.here !== "boolean") {
      throw new Error(`${tickLabel}.here is not boolean`);
    }
    if (
      !Array.isArray(tick.gives) ||
      tick.gives.some((give) => typeof give !== "string")
    ) {
      throw new Error(`${tickLabel}.gives is invalid`);
    }
    validateReach(tick.atLeast, `${tickLabel}.atLeast`);
  }
}

function exactlyOne(found: readonly Row[], label: string): Row {
  if (found.length !== 1) {
    throw new Error(`expected exactly one ${label}, found ${found.length}`);
  }
  return found[0]!;
}

function readThing(row: Row, kind: string, plugin: string, label: string): Row {
  if (row.kind !== kind || integer(row.fixed, `${label} fixed`) !== 1) {
    throw new Error(
      `${label} thing kind or fixed value does not match the candidate`,
    );
  }
  if (integer(row.archivedAt, `${label} thing archivedAt`) !== 0) {
    throw new Error(`${label} thing is archived`);
  }
  if (row.madeByKey !== `plugin/${plugin}`) {
    throw new Error(`${label} thing maker does not match ${plugin}`);
  }
  let madeBy: unknown;
  try {
    madeBy = JSON.parse(text(row.madeBy, `${label} madeBy`));
  } catch (error) {
    throw new Error(`${label} madeBy is not JSON`, { cause: error });
  }
  const maker = exactObject(madeBy, ["kind", "plugin"], `${label} madeBy`);
  if (maker.kind !== "plugin" || maker.plugin !== plugin) {
    throw new Error(`${label} madeBy does not match ${plugin}`);
  }
  if (row.view !== "") {
    throw new Error(`${label} view is not NO_VIEW`);
  }
  if (text(row.name, `${label} name`).length === 0) {
    throw new Error(`${label} display name is empty`);
  }
  if (integer(row.$v, `${label} thing row version`) !== 1) {
    throw new Error(`${label} thing row version is unsupported`);
  }
  return row;
}

function readPlace(
  row: Row,
  options: EvaluationOptions,
  kind: string,
  label: string,
): Row {
  if (
    row.workspace !== options.rootWorkspace ||
    row.kind !== kind ||
    integer(row.archivedAt, `${label} place archivedAt`) !== 0 ||
    integer(row.$v, `${label} place row version`) !== 1
  ) {
    throw new Error(`${label} place is not the expected active Root place`);
  }
  return row;
}

function readForm(row: Row, label: string): Row {
  const version = integer(row.version, `${label} form version`);
  const fingerprint = text(row.fingerprint, `${label} form fingerprint`);
  if (
    version === 0
      ? fingerprint !== ""
      : version < 1 || !/^[0-9a-f]{16}$/.test(fingerprint)
  ) {
    throw new Error(`${label} form summary version or fingerprint is invalid`);
  }
  if (
    integer(row.ticks$v, `${label} form ticks version`) !== 1 ||
    integer(row.$v, `${label} form row version`) !== 1
  ) {
    throw new Error(`${label} form version columns are unsupported`);
  }
  let ticks: unknown;
  try {
    ticks = JSON.parse(text(row.ticks, `${label} form ticks`));
  } catch (error) {
    throw new Error(`${label} form ticks are not JSON`, { cause: error });
  }
  validateRecordedTicks(ticks, `${label} recorded ticks`);
  return row;
}

function readChain(
  reviewed: ReviewedSnapshot,
  options: EvaluationOptions,
  label: "new" | "old",
): ChainState {
  const id = label === "old" ? options.oldThing : options.newThing;
  const kind = label === "old" ? OLD_KIND : NEW_KIND;
  const plugin = label === "old" ? OLD_PLUGIN : NEW_PLUGIN;
  const valueName = label === "old" ? OLD_VALUE : NEW_VALUE;
  const thing = readThing(
    exactlyOne(
      reviewed.things.filter((row) => row.thing === id),
      `${label} thing`,
    ),
    kind,
    plugin,
    label,
  );
  const place = readPlace(
    exactlyOne(
      reviewed.places.filter((row) => row.thing === id),
      `${label} place`,
    ),
    options,
    kind,
    label,
  );
  const form = readForm(
    exactlyOne(
      reviewed.kindForms.filter((row) => row.kind === kind),
      `${label} kind form`,
    ),
    label,
  );
  const document = exactlyOne(
    reviewed.documents.filter(
      (row) =>
        row.key === id &&
        row.owner === valueName &&
        row.namespace === "chord" &&
        row.kind === valueName,
    ),
    `${label} document identity`,
  );
  const documentId = integer(document.id, `${label} document id`);
  if (
    document.owner !== valueName ||
    document.namespace !== "chord" ||
    document.kind !== valueName ||
    document.retired_at !== null ||
    document.meta !== null ||
    document.host !== null
  ) {
    throw new Error(
      `${label} current document address, payload, or retirement state is unexpected`,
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
  if (
    !/^[0-9a-f]{16}$/.test(
      text(document.fingerprint, `${label} document fingerprint`),
    )
  ) {
    throw new Error(`${label} document fingerprint is invalid`);
  }
  const revisions = reviewed.revisions.filter(
    (row) => row.document_id === documentId,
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
  assertIntegrity(db, "store");
  const reviewed = readReviewedSnapshot(db, options);
  assertIdentityReferences(db, options, "before");
  const schemaRow = exactlyOne(reviewed.chordSchema, "chord schema row");
  if (
    schemaRow.singleton !== 1 ||
    schemaRow.version !== SUPPORTED_CHORD_SCHEMA
  ) {
    throw new Error(
      `unsupported chord schema version: ${String(schemaRow.version)}`,
    );
  }
  exactlyOne(reviewed.chordMeta, "chord meta singleton");
  const old = readChain(reviewed, options, "old");
  const current = readChain(reviewed, options, "new");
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
  const optionalReferences: Record<string, ReferenceTableReport> = {};
  if (reviewed.columns[ROLES] !== undefined) {
    optionalReferences[ROLES] = {
      columns: reviewed.columns[ROLES],
      reviewedRows: reviewed.roleReferences.length,
    };
  }
  if (reviewed.columns[PLUGIN_STATE] !== undefined) {
    optionalReferences[PLUGIN_STATE] = {
      columns: reviewed.columns[PLUGIN_STATE],
      reviewedRows: reviewed.pluginStateSources.length,
    };
  }
  return {
    differences,
    inventory: {
      chordTableReferences: reviewed.chordTableReferences.length,
      documents: reviewed.documents.length,
      kindForms: reviewed.kindForms.length,
      optionalReferences,
      revisions: reviewed.revisions.length,
      things: reviewed.things.length,
    },
    new: current,
    old,
    reviewed,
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
    comparison: "reviewed-logical-snapshot",
    differences: plan.differences,
    inventory: plan.inventory,
    migrationAllowed: plan.differences.length === 0,
    new: publicChain(plan.new),
    old: publicChain(plan.old),
    referenceInventory: "targeted-column-allowlist",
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

export function preflightDatabase(
  db: DatabaseSync,
  options: EvaluationOptions,
): PreflightReport {
  return publicPreflight(readPlan(db, options));
}

export function preflightStore(options: EvaluationOptions): PreflightReport {
  assertOptions(options);
  const db = openReadOnly(options.store, "store");
  try {
    return preflightDatabase(db, options);
  } finally {
    db.close();
  }
}

export function verifyBackup(options: BackupOptions): PreflightReport {
  assertOptions(options);
  distinctPaths([options.store, options.backup]);
  existingPath(options.store, "store");
  const db = openReadOnly(options.backup, "backup");
  try {
    return publicPreflight(readPlan(db, options));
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
    const storePlan = readPlan(store, options);
    const backupPlan = readPlan(backup, options);
    if (!isDeepStrictEqual(storePlan.reviewed, backupPlan.reviewed)) {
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
    const plan = readPlan(source, options);
    await sqliteBackup(source, destination);
    const restored = openReadOnly(destination, "backup");
    try {
      const restoredPlan = readPlan(restored, options);
      assertIntegrity(restored, "backup");
      if (!isDeepStrictEqual(plan.reviewed, restoredPlan.reviewed)) {
        throw new Error(
          "new backup does not match the reviewed source snapshot",
        );
      }
    } finally {
      restored.close();
    }
    return publicPreflight(plan);
  } finally {
    source.close();
  }
}

const cloneRows = (found: readonly Row[]): Row[] =>
  found.map((row) => ({ ...row }));

function cloneReviewed(before: ReviewedSnapshot): MutableReviewedSnapshot {
  return {
    chordMeta: cloneRows(before.chordMeta),
    chordSchema: cloneRows(before.chordSchema),
    chordTableReferences: cloneRows(before.chordTableReferences),
    columns: Object.fromEntries(
      Object.entries(before.columns).map(([table, columns]) => [
        table,
        [...columns],
      ]),
    ),
    documents: cloneRows(before.documents),
    kindForms: cloneRows(before.kindForms),
    outboxReferences: cloneRows(before.outboxReferences),
    places: cloneRows(before.places),
    pluginStateSources: cloneRows(before.pluginStateSources),
    revisions: cloneRows(before.revisions),
    roleReferences: cloneRows(before.roleReferences),
    schema: cloneRows(before.schema),
    things: cloneRows(before.things),
  };
}

function retirementSequence(
  db: DatabaseSync,
  before: ReviewedSnapshot,
  plan: Plan,
): number | null {
  if (plan.old.history === "none") {
    return null;
  }
  const meta = exactlyOne(before.chordMeta, "chord meta singleton");
  let floor = integer(meta.last_seq, "chord_meta.last_seq");
  const maxima = [
    one(db, "SELECT MAX(seq) AS seq FROM chord_revisions")?.seq,
    one(db, "SELECT MAX(created_at) AS seq FROM chord_documents")?.seq,
    one(db, "SELECT MAX(retired_at) AS seq FROM chord_documents")?.seq,
  ];
  for (const value of maxima) {
    if (value !== null && value !== undefined) {
      floor = Math.max(floor, integer(value, "sequence maximum"));
    }
  }
  const sequence = floor + 1;
  if (!Number.isSafeInteger(sequence)) {
    throw new Error("revision sequence exhausted");
  }
  return sequence;
}

function expectedAfter(
  before: ReviewedSnapshot,
  plan: Plan,
  sequence: number | null,
): ReviewedSnapshot {
  const expected = cloneReviewed(before);
  expected.things = expected.things.filter(
    (row) => row.thing !== plan.old.thingId,
  );
  expected.places = expected.places.filter(
    (row) => row.thing !== plan.old.thingId,
  );
  expected.kindForms = expected.kindForms.filter(
    (row) => row.kind !== OLD_KIND,
  );
  expected.documents = expected.documents
    .filter(
      (row) => plan.old.history !== "none" || row.id !== plan.old.documentId,
    )
    .map((row) =>
      row.id === plan.old.documentId && sequence !== null
        ? { ...row, retired_at: sequence }
        : row,
    );
  expected.revisions = expected.revisions.filter(
    (row) =>
      plan.old.history === "rewindable" ||
      row.document_id !== plan.old.documentId,
  );
  if (sequence !== null) {
    expected.chordMeta = expected.chordMeta.map((row) =>
      row.singleton === 1 ? { ...row, last_seq: sequence } : row,
    );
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

const planDocumentIds = (plan: Plan): readonly number[] => [
  plan.old.documentId,
  plan.new.documentId,
];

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
  let before: ReviewedSnapshot | undefined;
  let backupBefore: ReviewedSnapshot | undefined;
  let ids: readonly number[] | undefined;
  let transaction = false;
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("BEGIN IMMEDIATE;");
    transaction = true;
    const plan = readPlan(db, options);
    const backupPlan = readPlan(backup, options);
    requireEqualPlan(plan);
    before = plan.reviewed;
    backupBefore = backupPlan.reviewed;
    ids = planDocumentIds(plan);
    if (!isDeepStrictEqual(before, backupBefore)) {
      throw new Error(
        "backup does not match the reviewed source inside the migration transaction",
      );
    }
    const sequence = retirementSequence(db, before, plan);
    applyMigration(db, plan, sequence);
    const after = readReviewedSnapshot(db, options, ids);
    assertIdentityReferences(db, options, "after");
    assertIntegrity(db, "migrated copy");
    if (!isDeepStrictEqual(after, expectedAfter(before, plan, sequence))) {
      throw new Error(
        "migration changed the reviewed snapshot outside the fixed-row policy",
      );
    }
    if (!isDeepStrictEqual(readPlan(backup, options).reviewed, backupBefore)) {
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
    if (
      before !== undefined &&
      ids !== undefined &&
      !isDeepStrictEqual(readReviewedSnapshot(db, options, ids), before)
    ) {
      throw new Error("reviewed-snapshot rollback verification failed", {
        cause: error,
      });
    }
    if (
      backupBefore !== undefined &&
      !isDeepStrictEqual(readPlan(backup, options).reviewed, backupBefore)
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
    const plan = readPlan(backup, options);
    requireEqualPlan(plan);
    const before = plan.reviewed;
    const ids = planDocumentIds(plan);
    const sequence = retirementSequence(backup, before, plan);
    const after = readReviewedSnapshot(store, options, ids);
    assertIdentityReferences(store, options, "after");
    assertIntegrity(store, "postflight store");
    if (!isDeepStrictEqual(after, expectedAfter(before, plan, sequence))) {
      throw new Error(
        "postflight state differs from the reviewed backup and history policy",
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
    const oldRevisions = selectRows(
      store,
      "chord_revisions",
      ["seq"],
      "WHERE document_id = ?",
      [plan.old.documentId],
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
    const plan = readPlan(backup, options);
    requireEqualPlan(plan);
    await sqliteBackup(backup, destination);
    const restored = openReadOnly(destination, "restored copy");
    try {
      const restoredPlan = readPlan(restored, options);
      assertIntegrity(restored, "restored copy");
      if (!isDeepStrictEqual(plan.reviewed, restoredPlan.reviewed)) {
        throw new Error(
          "restored copy does not match the reviewed backup snapshot",
        );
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
  assertOptions(base);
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
