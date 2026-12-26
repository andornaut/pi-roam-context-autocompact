// Evaluation-only model of the dual-state survivor plan. Both handles must belong to a disposable copy and its
// operator-held backup. Never pass a live store. This module does not discover paths, create backups, or install code.
import { createHash } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

export const OLD_PLUGIN = "pi-roam-context-autocompact";
export const NEW_PLUGIN = "andornaut.context-autocompact";
export const OLD_KIND = `${OLD_PLUGIN}.settings`;
export const NEW_KIND = `${NEW_PLUGIN}.settings`;
export const OLD_VALUE = `${OLD_PLUGIN}.thresholds`;
export const NEW_VALUE = `${NEW_PLUGIN}.thresholds`;

const THINGS = "pi.things.store:pi.things.things";
const PLACES = "pi.things.store:pi.things.places";
const HISTORIES = ["none", "latest", "rewindable"] as const;

type Row = Record<string, SQLOutputValue>;
export type HistoryMode = (typeof HISTORIES)[number];
export type ChainChoice = "old" | "new";
export type ThresholdPair = {
  readonly backgroundKiB: number;
  readonly blockingKiB: number;
};
export type DualStateOptions = {
  readonly oldThing: string;
  readonly newThing: string;
  readonly rootWorkspace: string;
  readonly choices?: {
    readonly pair?: ChainChoice;
    readonly name?: ChainChoice;
  };
  /** Allows the model to remove a fixed old row from the disposable copy only. */
  readonly allowFixedCopyRemoval?: boolean;
};
export type ChainPreflight = {
  readonly thing: string;
  readonly name: string;
  readonly pair: ThresholdPair;
  readonly documentId: number;
  readonly revision: number;
  readonly baseSeq: number;
  readonly history: HistoryMode;
  readonly fixed: boolean;
};
export type DualStatePreflight = {
  readonly old: ChainPreflight;
  readonly new: ChainPreflight;
  readonly requiredChoices: readonly ("pair" | "name")[];
};
export type DualStateEvaluation = {
  readonly status: "evaluated-copy";
  readonly survivor: ChainPreflight;
  readonly retired: {
    readonly thing: string;
    readonly documentId: number;
    readonly history: HistoryMode;
    readonly fixed: boolean;
  };
  readonly choices: { readonly pair: ChainChoice; readonly name: ChainChoice };
  readonly digests: {
    readonly before: string;
    readonly backup: string;
    readonly after: string;
  };
};
type ChainState = ChainPreflight & { readonly document: Row };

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
const text = (value: SQLOutputValue, field: string): string => {
  if (typeof value !== "string") {
    throw new Error(`${field} is not text`);
  }
  return value;
};
const integer = (value: SQLOutputValue, field: string): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${field} is not a safe integer`);
  }
  return value;
};
const samePair = (left: ThresholdPair, right: ThresholdPair): boolean =>
  left.backgroundKiB === right.backgroundKiB &&
  left.blockingKiB === right.blockingKiB;

function requireColumns(
  db: DatabaseSync,
  table: string,
  required: readonly string[],
): void {
  const columns = rows(db, `PRAGMA table_info(${quote(table)})`);
  const names = new Set(
    columns.map((column) => text(column.name, "column name")),
  );
  const missing = required.filter((name) => !names.has(name));
  if (missing.length > 0) {
    throw new Error(`${table}: missing columns: ${missing.join(", ")}`);
  }
}

function pairOf(value: unknown, label: string): ThresholdPair {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} current value is not an object`);
  }
  const candidate = (value as { readonly value?: unknown }).value;
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    Array.isArray(candidate)
  ) {
    throw new Error(`${label} current document has no value object`);
  }
  const pair = candidate as Record<string, unknown>;
  const backgroundKiB = pair.backgroundKiB;
  const blockingKiB = pair.blockingKiB;
  if (
    typeof backgroundKiB !== "number" ||
    !Number.isInteger(backgroundKiB) ||
    backgroundKiB < 1 ||
    backgroundKiB > 1_048_576 ||
    typeof blockingKiB !== "number" ||
    !Number.isInteger(blockingKiB) ||
    blockingKiB < 1 ||
    blockingKiB > 1_048_576 ||
    backgroundKiB >= blockingKiB
  ) {
    throw new Error(`${label} current threshold pair is invalid`);
  }
  return { backgroundKiB, blockingKiB };
}

function assertNoPendingWrites(
  db: DatabaseSync,
  label: "old" | "new",
  plugin: string,
  thing: string,
): void {
  const pending = one(
    db,
    "SELECT seq FROM chord_outbox WHERE writes LIKE ? OR writes LIKE ? LIMIT 1",
    `%${plugin}%`,
    `%${thing}%`,
  );
  if (pending !== undefined) {
    throw new Error(`pending ${label} writes at seq ${String(pending.seq)}`);
  }
}

function readChain(
  db: DatabaseSync,
  label: "old" | "new",
  options: DualStateOptions,
): ChainState {
  const id = label === "old" ? options.oldThing : options.newThing;
  const kind = label === "old" ? OLD_KIND : NEW_KIND;
  const valueName = label === "old" ? OLD_VALUE : NEW_VALUE;
  const thing = one(db, `SELECT * FROM ${quote(THINGS)} WHERE thing = ?`, id);
  if (thing === undefined) {
    throw new Error(`missing ${label} thing: ${id}`);
  }
  if (thing.kind !== kind) {
    throw new Error(
      `${label} thing has kind ${String(thing.kind)}, expected ${kind}`,
    );
  }
  const fixed = integer(thing.fixed, `${label} thing fixed`);
  if (fixed !== 0 && fixed !== 1) {
    throw new Error(`${label} thing fixed is not boolean`);
  }
  const place = one(db, `SELECT * FROM ${quote(PLACES)} WHERE thing = ?`, id);
  if (
    place === undefined ||
    place.workspace !== options.rootWorkspace ||
    place.kind !== kind
  ) {
    throw new Error(
      `${label} thing is not at the expected Root workspace and kind`,
    );
  }
  const documents = rows(
    db,
    "SELECT * FROM chord_documents WHERE owner = ? AND namespace = 'chord' " +
      "AND kind = ? AND key = ? AND retired_at IS NULL",
    valueName,
    valueName,
    id,
  );
  if (documents.length !== 1) {
    throw new Error(
      `${label} current document address collision or absence: expected one, found ${documents.length}`,
    );
  }
  const document = documents[0]!;
  const documentId = integer(document.id, `${label} document id`);
  const revision = integer(document.revision, `${label} document revision`);
  const history = text(document.history, `${label} document history`);
  if (!HISTORIES.includes(history as HistoryMode)) {
    throw new Error(`${label} document has unsupported history: ${history}`);
  }
  const base = one(
    db,
    "SELECT seq, kind, version, content FROM chord_revisions " +
      "WHERE document_id = ? ORDER BY seq DESC LIMIT 1",
    documentId,
  );
  if (base === undefined || base.kind !== "base") {
    throw new Error(`${label} current revision is not a supported full base`);
  }
  if (base.version !== document.version) {
    throw new Error(`${label} current base and document versions differ`);
  }
  let stored: unknown;
  try {
    stored = JSON.parse(text(base.content, `${label} base content`));
  } catch (error) {
    throw new Error(`${label} current base is not JSON`, { cause: error });
  }
  return {
    thing: id,
    name: text(thing.name, `${label} thing name`),
    pair: pairOf(stored, label),
    documentId,
    revision,
    baseSeq: integer(base.seq, `${label} base seq`),
    history: history as HistoryMode,
    fixed: fixed === 1,
    document,
  };
}

function assertNoAdditionalRowIdentities(
  db: DatabaseSync,
  table: string,
  noun: "thing" | "place",
  options: DualStateOptions,
): void {
  const extra = one(
    db,
    `SELECT thing, kind FROM ${quote(table)} WHERE kind IN (?, ?) ` +
      "AND thing NOT IN (?, ?) LIMIT 1",
    OLD_KIND,
    NEW_KIND,
    options.oldThing,
    options.newThing,
  );
  if (extra !== undefined) {
    const label = extra.kind === OLD_KIND ? "old" : "new";
    throw new Error(
      `additional ${label} ${noun} identity: ${String(extra.thing)}`,
    );
  }
}

function assertRevisionSequencesUnique(db: DatabaseSync): void {
  const collision = one(
    db,
    "SELECT document_id, seq FROM chord_revisions " +
      "GROUP BY document_id, seq HAVING COUNT(*) > 1 LIMIT 1",
  );
  if (collision !== undefined) {
    throw new Error(
      `revision sequence collision for document ${String(collision.document_id)} at seq ${String(collision.seq)}`,
    );
  }
}

// Roles, ticks, and other references are outside this exact table inventory and require separate preflight.
function readPlan(
  db: DatabaseSync,
  options: DualStateOptions,
): {
  readonly old: ChainState;
  readonly new: ChainState;
  readonly requiredChoices: readonly ("pair" | "name")[];
} {
  if (options.oldThing === options.newThing) {
    throw new Error("old and new thing ids must differ");
  }
  requireColumns(db, THINGS, ["thing", "kind", "name", "fixed"]);
  requireColumns(db, PLACES, ["thing", "workspace", "kind"]);
  requireColumns(db, "chord_meta", ["singleton", "last_seq"]);
  requireColumns(db, "chord_outbox", ["seq", "writes"]);
  requireColumns(db, "chord_documents", [
    "id",
    "owner",
    "namespace",
    "kind",
    "key",
    "history",
    "retired_at",
    "revision",
    "version",
    "fingerprint",
  ]);
  requireColumns(db, "chord_revisions", [
    "document_id",
    "seq",
    "kind",
    "version",
    "content",
  ]);
  const addressCollision = one(
    db,
    "SELECT owner, namespace, kind, key FROM chord_documents WHERE retired_at IS NULL " +
      "GROUP BY owner, namespace, kind, key HAVING COUNT(*) > 1 LIMIT 1",
  );
  if (addressCollision !== undefined) {
    throw new Error("live chord document address collision");
  }
  assertRevisionSequencesUnique(db);
  assertNoAdditionalRowIdentities(db, THINGS, "thing", options);
  assertNoAdditionalRowIdentities(db, PLACES, "place", options);
  assertNoPendingWrites(db, "old", OLD_PLUGIN, options.oldThing);
  assertNoPendingWrites(db, "new", NEW_PLUGIN, options.newThing);
  const old = readChain(db, "old", options);
  const current = readChain(db, "new", options);
  const documents = rows(
    db,
    "SELECT id, owner, kind, retired_at FROM chord_documents " +
      "WHERE owner IN (?, ?) OR kind IN (?, ?)",
    OLD_VALUE,
    NEW_VALUE,
    OLD_VALUE,
    NEW_VALUE,
  );
  const expectedDocuments = new Set([old.documentId, current.documentId]);
  for (const document of documents) {
    const id = integer(document.id, "document id");
    if (expectedDocuments.has(id)) {
      continue;
    }
    const label =
      document.owner === OLD_VALUE || document.kind === OLD_VALUE
        ? "old"
        : "new";
    const target =
      document.retired_at === null ? "live address" : "retired target";
    throw new Error(
      `additional ${label} document identity at ${target}: ${id}`,
    );
  }
  if (
    documents.length !== 2 ||
    !documents.some((row) => row.id === old.documentId) ||
    !documents.some((row) => row.id === current.documentId)
  ) {
    throw new Error("dual chain document address or cross-link collision");
  }
  const requiredChoices: ("pair" | "name")[] = [];
  if (!samePair(old.pair, current.pair)) {
    requiredChoices.push("pair");
  }
  if (old.name !== current.name) {
    requiredChoices.push("name");
  }
  return { old, new: current, requiredChoices };
}

const publicChain = (chain: ChainState): ChainPreflight => ({
  thing: chain.thing,
  name: chain.name,
  pair: chain.pair,
  documentId: chain.documentId,
  revision: chain.revision,
  baseSeq: chain.baseSeq,
  history: chain.history,
  fixed: chain.fixed,
});

/** Reads a disposable copy without writing it and reports choices that only the operator can settle. */
export function preflightDualStateCopy(
  copy: DatabaseSync,
  options: DualStateOptions,
): DualStatePreflight {
  const plan = readPlan(copy, options);
  return {
    old: publicChain(plan.old),
    new: publicChain(plan.new),
    requiredChoices: plan.requiredChoices,
  };
}

function byJson(left: Row, right: Row): number {
  const a = JSON.stringify(left) ?? "";
  const b = JSON.stringify(right) ?? "";
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Includes schema objects and every user table row, independently of SQLite scan order. */
function snapshot(db: DatabaseSync): unknown {
  const schema = rows(
    db,
    "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name",
  );
  const tables: Record<string, unknown> = {};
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

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function chosen(
  kind: "pair" | "name",
  differs: boolean,
  choice: ChainChoice | undefined,
): ChainChoice {
  if (choice !== undefined) {
    return choice;
  }
  if (differs) {
    throw new Error(
      `competing current ${kind} values require an explicit choice after preflight`,
    );
  }
  return "new";
}

function revisionAllocator(db: DatabaseSync): () => number {
  const meta = one(db, "SELECT last_seq FROM chord_meta WHERE singleton = 1");
  if (meta === undefined) {
    throw new Error("chord_meta has no singleton row");
  }
  const maximum = one(db, "SELECT MAX(seq) AS seq FROM chord_revisions")?.seq;
  const created = one(
    db,
    "SELECT MAX(created_at) AS seq FROM chord_documents",
  )?.seq;
  const retired = one(
    db,
    "SELECT MAX(retired_at) AS seq FROM chord_documents",
  )?.seq;
  let floor = Math.max(
    integer(meta.last_seq, "chord_meta.last_seq"),
    typeof maximum === "number" ? maximum : 0,
    typeof created === "number" ? created : 0,
    typeof retired === "number" ? retired : 0,
  );
  return () => {
    const seq = floor + 1;
    if (!Number.isSafeInteger(seq)) {
      throw new Error("revision sequence exhausted");
    }
    if (one(db, "SELECT seq FROM chord_revisions WHERE seq = ? LIMIT 1", seq)) {
      throw new Error(`revision sequence collision at ${seq}`);
    }
    floor = seq;
    return seq;
  };
}

function writeSurvivorPair(
  db: DatabaseSync,
  survivor: ChainState,
  pair: ThresholdPair,
  nextSeq: () => number,
): void {
  if (samePair(survivor.pair, pair)) {
    return;
  }
  const seq = nextSeq();
  db.prepare(
    "INSERT INTO chord_revisions (document_id, seq, kind, version, content) " +
      "VALUES (?, ?, 'base', ?, ?)",
  ).run(
    survivor.documentId,
    seq,
    survivor.document.version!,
    JSON.stringify({ value: pair }),
  );
  const changed = db
    .prepare(
      "UPDATE chord_documents SET revision = revision + 1 " +
        "WHERE id = ? AND revision = ? AND retired_at IS NULL",
    )
    .run(survivor.documentId, survivor.revision).changes;
  if (changed !== 1) {
    throw new Error(`survivor revision collision at ${survivor.revision}`);
  }
  if (survivor.history !== "rewindable") {
    db.prepare(
      "DELETE FROM chord_revisions WHERE document_id = ? AND seq < ?",
    ).run(survivor.documentId, seq);
  }
}

function verifySurvivor(
  db: DatabaseSync,
  options: DualStateOptions,
  before: ChainState,
  name: string,
  pair: ThresholdPair,
  pairChanged: boolean,
): ChainState {
  const survivor = readChain(db, "new", options);
  if (
    survivor.thing !== options.newThing ||
    survivor.documentId !== before.documentId ||
    survivor.name !== name ||
    !samePair(survivor.pair, pair) ||
    survivor.revision !== before.revision + (pairChanged ? 1 : 0)
  ) {
    throw new Error("survivor verification failed before old-row removal");
  }
  return survivor;
}

function retireOldChain(db: DatabaseSync, old: ChainState, seq: number): void {
  if (old.history === "none") {
    db.prepare("DELETE FROM chord_revisions WHERE document_id = ?").run(
      old.documentId,
    );
    const removed = db
      .prepare(
        "DELETE FROM chord_documents WHERE id = ? AND revision = ? AND retired_at IS NULL",
      )
      .run(old.documentId, old.revision).changes;
    if (removed !== 1) {
      throw new Error("old document revision collision during retirement");
    }
  } else {
    const retired = db
      .prepare(
        "UPDATE chord_documents SET retired_at = ? " +
          "WHERE id = ? AND revision = ? AND retired_at IS NULL",
      )
      .run(seq, old.documentId, old.revision).changes;
    if (retired !== 1) {
      throw new Error("old document revision collision during retirement");
    }
    if (old.history === "latest") {
      db.prepare("DELETE FROM chord_revisions WHERE document_id = ?").run(
        old.documentId,
      );
    }
  }
}

function verifyRetired(db: DatabaseSync, old: ChainState, seq: number): void {
  const document = one(
    db,
    "SELECT retired_at FROM chord_documents WHERE id = ?",
    old.documentId,
  );
  const revisions = one(
    db,
    "SELECT COUNT(*) AS count FROM chord_revisions WHERE document_id = ?",
    old.documentId,
  )!.count;
  if (old.history === "none") {
    if (document !== undefined || revisions !== 0) {
      throw new Error("old none-history document was not fully retired");
    }
  } else if (
    document?.retired_at !== seq ||
    (old.history === "latest" ? revisions !== 0 : revisions === 0)
  ) {
    throw new Error(
      `old ${old.history}-history document retirement verification failed`,
    );
  }
}

/**
 * Evaluates the survivor plan transactionally on a disposable copy. The backup must already exist and match every
 * schema object and row. Differing pairs or names require explicit choices. A fixed old row also requires the
 * copy-only internal-removal opt-in because Pi Roam's public removal refuses fixed things.
 */
export function evaluateDualStateCopy(
  copy: DatabaseSync,
  backup: DatabaseSync,
  options: DualStateOptions,
): DualStateEvaluation {
  copy.exec("BEGIN IMMEDIATE;");
  let before: unknown;
  try {
    before = snapshot(copy);
    const backupSnapshot = snapshot(backup);
    if (!isDeepStrictEqual(before, backupSnapshot)) {
      throw new Error(
        "operator-held backup does not match the evaluation copy",
      );
    }
    const plan = readPlan(copy, options);
    const pairChoice = chosen(
      "pair",
      !samePair(plan.old.pair, plan.new.pair),
      options.choices?.pair,
    );
    const nameChoice = chosen(
      "name",
      plan.old.name !== plan.new.name,
      options.choices?.name,
    );
    if (plan.old.fixed && options.allowFixedCopyRemoval !== true) {
      throw new Error(
        "old thing is fixed: public removal is refused; explicit copy-only internal removal is required",
      );
    }
    const pair = pairChoice === "old" ? plan.old.pair : plan.new.pair;
    const name = nameChoice === "old" ? plan.old.name : plan.new.name;
    const pairChanged = !samePair(plan.new.pair, pair);
    const nextSeq = revisionAllocator(copy);
    writeSurvivorPair(copy, plan.new, pair, nextSeq);
    if (plan.new.name !== name) {
      const renamed = copy
        .prepare(
          `UPDATE ${quote(THINGS)} SET name = ? WHERE thing = ? AND kind = ?`,
        )
        .run(name, options.newThing, NEW_KIND).changes;
      if (renamed !== 1) {
        throw new Error("survivor rename failed before old-row removal");
      }
    }
    verifySurvivor(copy, options, plan.new, name, pair, pairChanged);

    const retirementSeq = nextSeq();
    retireOldChain(copy, plan.old, retirementSeq);
    const placeRemoved = copy
      .prepare(`DELETE FROM ${quote(PLACES)} WHERE thing = ? AND workspace = ?`)
      .run(options.oldThing, options.rootWorkspace).changes;
    const thingRemoved = copy
      .prepare(`DELETE FROM ${quote(THINGS)} WHERE thing = ? AND kind = ?`)
      .run(options.oldThing, OLD_KIND).changes;
    if (placeRemoved !== 1 || thingRemoved !== 1) {
      throw new Error(
        "old Root row removal failed after survivor verification",
      );
    }
    verifyRetired(copy, plan.old, retirementSeq);
    const survivor = verifySurvivor(
      copy,
      options,
      plan.new,
      name,
      pair,
      pairChanged,
    );
    const integrity = rows(copy, "PRAGMA integrity_check");
    if (
      integrity.length === 0 ||
      integrity.some((row) => row.integrity_check !== "ok")
    ) {
      throw new Error("evaluation copy integrity check failed");
    }
    const seq = one(
      copy,
      "SELECT last_seq FROM chord_meta WHERE singleton = 1",
    )!.last_seq;
    if (typeof seq !== "number" || seq < retirementSeq) {
      copy
        .prepare("UPDATE chord_meta SET last_seq = ? WHERE singleton = 1")
        .run(retirementSeq);
    }
    if (!isDeepStrictEqual(snapshot(backup), backupSnapshot)) {
      throw new Error("operator-held backup changed during evaluation");
    }
    const after = snapshot(copy);
    const result: DualStateEvaluation = {
      status: "evaluated-copy",
      survivor: publicChain(survivor),
      retired: {
        thing: plan.old.thing,
        documentId: plan.old.documentId,
        history: plan.old.history,
        fixed: plan.old.fixed,
      },
      choices: { pair: pairChoice, name: nameChoice },
      digests: {
        before: digest(before),
        backup: digest(backupSnapshot),
        after: digest(after),
      },
    };
    copy.exec("COMMIT;");
    return result;
  } catch (error) {
    let rollbackError: unknown;
    try {
      copy.exec("ROLLBACK;");
    } catch (caught) {
      rollbackError = caught;
    }
    if (rollbackError !== undefined) {
      throw new Error("evaluation rollback failed", {
        cause: rollbackError ?? error,
      });
    }
    if (before !== undefined && !isDeepStrictEqual(snapshot(copy), before)) {
      throw new Error("full-snapshot rollback verification failed", {
        cause: error,
      });
    }
    throw error;
  }
}
