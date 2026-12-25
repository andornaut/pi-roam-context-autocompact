import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { it, type TestContext } from "node:test";

import { migrateStore } from "../docs/migrate-to-andornaut-context-autocompact.ts";

const OLD = "pi-roam-context-autocompact";
const NEW = "andornaut.context-autocompact";
const OLD_KIND = `${OLD}.settings`;
const NEW_KIND = `${NEW}.settings`;
const OLD_VALUE = `${OLD}.thresholds`;
const NEW_VALUE = `${NEW}.thresholds`;
const THINGS = "pi.things.store:pi.things.things";
const PLACES = "pi.things.store:pi.things.places";
const KIND_FORMS = "pi.things.store:pi.things.kind-forms";
const PLUGIN_STATE = "pi.plugin-state.store:pi.plugin-state.source-records";
const THING_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_THING_ID = "22222222-2222-4222-8222-222222222222";
const WORKSPACE = "workspace-fixture";
const DISPLAY_NAME = "Context autocompact";
const CUSTOM_NAME = "My compaction thresholds";
const OLD_VIEW = `${OLD}.settings-view`;
const NEW_VIEW = `${NEW}.settings-view`;
const OLD_HOST = `${OLD}.host`;
const NEW_HOST = `${NEW}.host`;
const OLD_META = JSON.stringify({ nested: { plugin: OLD }, owner: OLD });
const NEW_META = OLD_META.replaceAll(OLD, NEW);
const OLD_TICKS = JSON.stringify({
  version: 1,
  ticks: [],
  override: false,
  placeAtLeast: null,
  plugin: OLD,
});
const NEW_TICKS = OLD_TICKS.replaceAll(OLD, NEW);
const REVISION_CONTENT = `{
  "value": {"backgroundKiB": 256, "blockingKiB": 1024, "previous": "${OLD}"}
}`;
const PLUGIN_SOURCE = `git:github.com/andornaut/${OLD}`;
const PLUGIN_BOUNDARY = JSON.stringify([{ plugin: OLD, version: "0.1.0" }]);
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
const DOCUMENT_IDENTITY_FIELDS = [
  "owner",
  "namespace",
  "kind",
  "meta",
  "host",
] as const;

const SCHEMA = `
  CREATE TABLE chord_store_schema (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    version INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE chord_meta (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    last_seq INTEGER NOT NULL,
    next_id INTEGER NOT NULL,
    outbox INTEGER NOT NULL CHECK (outbox IN (0, 1)),
    outbox_floor INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE chord_outbox (
    seq INTEGER PRIMARY KEY,
    format INTEGER NOT NULL,
    next_id INTEGER NOT NULL,
    writes TEXT NOT NULL
  ) STRICT;
  CREATE TABLE chord_tables (
    name TEXT PRIMARY KEY,
    definition TEXT NOT NULL
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE chord_documents (
    id INTEGER PRIMARY KEY,
    owner TEXT NOT NULL,
    namespace TEXT NOT NULL,
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    history TEXT NOT NULL CHECK (history IN ('none', 'latest', 'rewindable')),
    created_at INTEGER NOT NULL,
    retired_at INTEGER,
    meta TEXT,
    revision INTEGER NOT NULL,
    version INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    host TEXT
  ) STRICT;
  CREATE UNIQUE INDEX chord_documents_live ON chord_documents (
    owner, namespace, kind, key
  ) WHERE retired_at IS NULL;
  CREATE INDEX chord_documents_address ON chord_documents (
    owner, namespace, kind, key, created_at
  );
  CREATE INDEX chord_documents_scope ON chord_documents (owner, namespace, id);
  CREATE INDEX chord_documents_host ON chord_documents (host) WHERE host IS NOT NULL;
  CREATE TABLE chord_revisions (
    document_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('base', 'delta')),
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (document_id, seq)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX chord_revisions_bases ON chord_revisions (document_id, seq)
    WHERE kind = 'base';
  CREATE TABLE "pi.things.store:pi.things.things" (
    thing TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    view TEXT NOT NULL,
    madeBy TEXT NOT NULL,
    madeBy$v INTEGER NOT NULL,
    madeByKey TEXT NOT NULL,
    madeAt INTEGER NOT NULL,
    fixed INTEGER NOT NULL CHECK (fixed IN (0, 1)),
    touchedAt INTEGER NOT NULL,
    attention TEXT NOT NULL,
    summary TEXT NOT NULL,
    summary$v INTEGER NOT NULL,
    summaryVersion INTEGER NOT NULL,
    archivedAt INTEGER NOT NULL DEFAULT 0,
    keptBy TEXT NOT NULL DEFAULT '',
    keptLayer TEXT NOT NULL DEFAULT '',
    keptFile TEXT NOT NULL DEFAULT '',
    runsState INTEGER NOT NULL DEFAULT 0,
    runs TEXT,
    runs$v INTEGER,
    runsMark TEXT NOT NULL DEFAULT '',
    "$v" INTEGER NOT NULL,
    PRIMARY KEY (thing)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE "pi.things.store:pi.things.places" (
    thing TEXT NOT NULL,
    workspace TEXT NOT NULL,
    kind TEXT NOT NULL,
    archivedAt INTEGER NOT NULL DEFAULT 0,
    "$v" INTEGER NOT NULL,
    PRIMARY KEY (thing)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE "pi.things.store:pi.things.kind-forms" (
    kind TEXT NOT NULL,
    version INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    ticks TEXT NOT NULL,
    ticks$v INTEGER NOT NULL,
    "$v" INTEGER NOT NULL,
    PRIMARY KEY (kind)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE "pi.plugin-state.store:pi.plugin-state.source-records" (
    source TEXT NOT NULL,
    layer TEXT NOT NULL,
    request TEXT NOT NULL,
    revision INTEGER NOT NULL,
    runningRequest TEXT,
    runningKind TEXT,
    runningNpmName TEXT,
    runningVersion TEXT,
    runningUrl TEXT,
    runningRefKind TEXT,
    runningRefName TEXT,
    runningCommit TEXT,
    runningPath TEXT,
    copy TEXT,
    targetKind TEXT,
    targetNpmName TEXT,
    targetVersion TEXT,
    targetUrl TEXT,
    targetRefKind TEXT,
    targetRefName TEXT,
    targetCommit TEXT,
    targetPath TEXT,
    targetCopy TEXT,
    pending TEXT NOT NULL,
    pendingWhy TEXT,
    publishedAt INTEGER,
    boundary TEXT,
    boundary$v INTEGER,
    "$v" INTEGER NOT NULL,
    PRIMARY KEY (source)
  ) STRICT, WITHOUT ROWID;
`;

type Row = Record<string, SQLOutputValue>;
type ThingFixture = {
  readonly thing: string;
  readonly kind: string;
  readonly name: string;
  readonly view: string;
  readonly plugin: string;
  readonly rowVersion?: number;
};

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const all = (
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

async function scratch(t: TestContext): Promise<{
  backup: string;
  folder: string;
  store: string;
}> {
  const folder = await mkdtemp(
    join(tmpdir(), "context-autocompact-migrate-test-"),
  );
  t.after(() => rm(folder, { recursive: true, force: true }));
  return {
    backup: join(folder, "backup.sqlite"),
    folder,
    store: join(folder, "store.sqlite"),
  };
}

function insertRow(
  db: DatabaseSync,
  table: string,
  columns: readonly string[],
  values: SQLOutputValue[],
): void {
  db.prepare(
    `INSERT INTO ${quote(table)} (${columns.map(quote).join(", ")}) ` +
      `VALUES (${columns.map(() => "?").join(", ")})`,
  ).run(...values);
}

function insertThing(db: DatabaseSync, fixture: ThingFixture): void {
  insertRow(
    db,
    THINGS,
    [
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
    [
      fixture.thing,
      fixture.kind,
      fixture.name,
      fixture.view,
      JSON.stringify({ kind: "plugin", plugin: fixture.plugin }),
      1,
      `plugin/${fixture.plugin}`,
      10,
      1,
      10,
      "none",
      "null",
      1,
      0,
      0,
      "",
      "",
      "",
      0,
      null,
      null,
      "",
      fixture.rowVersion ?? 9,
    ],
  );
}

function insertDocument(
  db: DatabaseSync,
  id: number,
  owner: string,
  kind: string,
  key: string,
): void {
  insertRow(db, "chord_documents", DOCUMENT_COLUMNS, [
    id,
    owner,
    "chord",
    kind,
    key,
    "none",
    20,
    null,
    null,
    1,
    1,
    "new",
    null,
  ]);
}

function seed(store: string, name = DISPLAY_NAME): void {
  const db = new DatabaseSync(store);
  try {
    db.exec(SCHEMA);
    insertRow(db, "chord_store_schema", ["singleton", "version"], [1, 4]);
    insertRow(
      db,
      "chord_meta",
      ["singleton", "last_seq", "next_id", "outbox", "outbox_floor"],
      [1, 0, 2, 0, 0],
    );
    insertThing(db, {
      thing: THING_ID,
      kind: OLD_KIND,
      name,
      view: OLD_VIEW,
      plugin: OLD,
    });
    insertRow(
      db,
      PLACES,
      ["thing", "workspace", "kind", "archivedAt", "$v"],
      [THING_ID, WORKSPACE, OLD_KIND, 0, 4],
    );
    insertRow(
      db,
      KIND_FORMS,
      ["kind", "version", "fingerprint", "ticks", "ticks$v", "$v"],
      [OLD_KIND, 0, "form-fingerprint", OLD_TICKS, 1, 6],
    );
    insertRow(db, "chord_documents", DOCUMENT_COLUMNS, [
      7,
      OLD_VALUE,
      "chord",
      OLD_VALUE,
      THING_ID,
      "none",
      10,
      null,
      OLD_META,
      4,
      1,
      "threshold-fingerprint",
      OLD_HOST,
    ]);
    insertRow(
      db,
      "chord_revisions",
      ["document_id", "seq", "kind", "version", "content"],
      [7, 10, "base", 1, REVISION_CONTENT],
    );
    // Release-owned plugin state deliberately keeps the old ID.
    insertRow(
      db,
      PLUGIN_STATE,
      [
        "source",
        "layer",
        "request",
        "revision",
        "pending",
        "boundary",
        "boundary$v",
        "$v",
      ],
      [PLUGIN_SOURCE, "app", PLUGIN_SOURCE, 1, "none", PLUGIN_BOUNDARY, 1, 1],
    );
  } finally {
    db.close();
  }
}

/** Compares rows independently of SQLite's scan order. */
function byJson(a: Row, b: Row): number {
  const left = JSON.stringify(a) ?? "";
  const right = JSON.stringify(b) ?? "";
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Reads schema and rows for logical comparisons. */
function snapshot(path: string): unknown {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const schema = all(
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
        tables[entry.name] = all(db, `SELECT * FROM ${quote(entry.name)}`).sort(
          byJson,
        );
      }
    }
    return { schema, tables };
  } finally {
    db.close();
  }
}

/** Checks every non-identity column, including Chord's version columns, against the backup. */
function assertOtherColumnsEqual(
  before: DatabaseSync,
  after: DatabaseSync,
  table: string,
  excluded: readonly string[],
): void {
  const beforeRow = one(before, `SELECT * FROM ${quote(table)}`)!;
  const afterRow = one(after, `SELECT * FROM ${quote(table)}`)!;
  assert.deepEqual(Object.keys(afterRow).sort(), Object.keys(beforeRow).sort());
  for (const key of Object.keys(beforeRow)) {
    if (!excluded.includes(key)) {
      assert.deepEqual(afterRow[key], beforeRow[key], `${table}.${key}`);
    }
  }
}

it("migrates current identities and preserves everything else", async (t) => {
  const { backup, folder, store } = await scratch(t);
  seed(store);
  const original = snapshot(store);

  assert.deepEqual(await migrateStore(store, backup), {
    things: 1,
    places: 1,
    kindForms: 1,
    documents: 1,
  });
  assert.deepEqual(snapshot(backup), original);

  const before = new DatabaseSync(backup, { readOnly: true });
  const db = new DatabaseSync(store, { readOnly: true });
  try {
    const thing = one(db, `SELECT * FROM ${quote(THINGS)}`)!;
    assert.equal(thing.thing, THING_ID);
    assert.equal(thing.kind, NEW_KIND);
    assert.equal(thing.name, DISPLAY_NAME);
    assert.equal(thing.view, NEW_VIEW);
    assert.equal(thing.madeBy, JSON.stringify({ kind: "plugin", plugin: NEW }));
    assert.equal(thing.madeByKey, `plugin/${NEW}`);
    const place = one(db, `SELECT * FROM ${quote(PLACES)}`)!;
    assert.equal(place.kind, NEW_KIND);
    assert.equal(place.workspace, WORKSPACE);
    const form = one(db, `SELECT * FROM ${quote(KIND_FORMS)}`)!;
    assert.equal(form.kind, NEW_KIND);
    assert.equal(form.ticks, NEW_TICKS);
    const document = one(db, "SELECT * FROM chord_documents")!;
    assert.equal(document.owner, NEW_VALUE);
    assert.equal(document.namespace, "chord");
    assert.equal(document.kind, NEW_VALUE);
    assert.equal(document.key, THING_ID);
    assert.equal(document.meta, NEW_META);
    assert.equal(document.host, NEW_HOST);

    assertOtherColumnsEqual(before, db, THINGS, [
      "kind",
      "view",
      "madeBy",
      "madeByKey",
    ]);
    assertOtherColumnsEqual(before, db, PLACES, ["kind"]);
    assertOtherColumnsEqual(before, db, KIND_FORMS, ["kind", "ticks"]);
    assertOtherColumnsEqual(
      before,
      db,
      "chord_documents",
      DOCUMENT_IDENTITY_FIELDS,
    );
    assertOtherColumnsEqual(before, db, "chord_revisions", []);
    assertOtherColumnsEqual(before, db, PLUGIN_STATE, []);

    const revision = one(db, "SELECT * FROM chord_revisions")!;
    assert.equal(revision.content, REVISION_CONTENT);
    assert.equal(revision.content.includes(OLD), true);
    assert.equal(
      one(db, `SELECT boundary FROM ${quote(PLUGIN_STATE)}`)!.boundary,
      PLUGIN_BOUNDARY,
    );
    assert.equal(
      one(db, `SELECT source FROM ${quote(PLUGIN_STATE)}`)!.source,
      PLUGIN_SOURCE,
    );
    const targetedQueries = [
      `SELECT kind, view, madeBy, madeByKey FROM ${quote(THINGS)}`,
      `SELECT kind FROM ${quote(PLACES)}`,
      `SELECT kind, ticks FROM ${quote(KIND_FORMS)}`,
      "SELECT owner, namespace, kind, meta, host FROM chord_documents",
    ];
    for (const query of targetedQueries) {
      assert.equal(JSON.stringify(all(db, query)).includes(OLD), false, query);
    }
    assert.equal(one(db, "PRAGMA integrity_check")!.integrity_check, "ok");
  } finally {
    db.close();
    before.close();
  }

  const beforeRerun = snapshot(store);
  const secondBackup = join(folder, "second-backup.sqlite");
  assert.deepEqual(await migrateStore(store, secondBackup), {
    things: 0,
    places: 0,
    kindForms: 0,
    documents: 0,
  });
  assert.deepEqual(snapshot(store), beforeRerun);
  assert.deepEqual(snapshot(secondBackup), beforeRerun);
});

it("preserves a customized display name", async (t) => {
  const { backup, store } = await scratch(t);
  seed(store, CUSTOM_NAME);
  await migrateStore(store, backup);
  const db = new DatabaseSync(store, { readOnly: true });
  try {
    const thing = one(db, `SELECT * FROM ${quote(THINGS)}`)!;
    assert.equal(thing.name, CUSTOM_NAME);
    assert.equal(thing.kind, NEW_KIND);
  } finally {
    db.close();
  }
});

it("refuses old and new thing identities", async (t) => {
  const { backup, store } = await scratch(t);
  seed(store);
  const db = new DatabaseSync(store);
  insertThing(db, {
    thing: OTHER_THING_ID,
    kind: NEW_KIND,
    name: "New settings",
    view: NEW_VIEW,
    plugin: NEW,
  });
  db.close();
  const before = snapshot(store);

  await assert.rejects(migrateStore(store, backup), /both exist/);
  assert.deepEqual(snapshot(store), before);
  assert.deepEqual(snapshot(backup), before);
});

it("refuses conflicting old and new kind forms", async (t) => {
  const { backup, store } = await scratch(t);
  seed(store);
  const db = new DatabaseSync(store);
  insertRow(
    db,
    KIND_FORMS,
    ["kind", "version", "fingerprint", "ticks", "ticks$v", "$v"],
    [NEW_KIND, 0, "conflicting-fingerprint", NEW_TICKS, 1, 6],
  );
  db.close();
  const before = snapshot(store);

  await assert.rejects(migrateStore(store, backup), /kind forms differ/);
  assert.deepEqual(snapshot(store), before);
  assert.deepEqual(snapshot(backup), before);
});

it("refuses a document address collision", async (t) => {
  const { backup, store } = await scratch(t);
  seed(store);
  const db = new DatabaseSync(store);
  insertDocument(db, 8, NEW_VALUE, NEW_VALUE, THING_ID);
  db.close();
  const before = snapshot(store);

  await assert.rejects(migrateStore(store, backup), /address conflict/);
  assert.deepEqual(snapshot(store), before);
  assert.deepEqual(snapshot(backup), before);
});

it("refuses pending old writes", async (t) => {
  const { backup, store } = await scratch(t);
  seed(store);
  const db = new DatabaseSync(store);
  insertRow(
    db,
    "chord_outbox",
    ["seq", "format", "next_id", "writes"],
    [1, 1, 2, JSON.stringify({ owner: OLD_VALUE })],
  );
  db.close();
  const before = snapshot(store);

  await assert.rejects(migrateStore(store, backup), /pending writes/);
  assert.deepEqual(snapshot(store), before);
  assert.deepEqual(snapshot(backup), before);
});

it("refuses unsupported old chord tables", async (t) => {
  const { backup, store } = await scratch(t);
  seed(store);
  const db = new DatabaseSync(store);
  insertRow(
    db,
    "chord_tables",
    ["name", "definition"],
    [`${OLD}.legacy`, JSON.stringify({ table: `${OLD}.legacy` })],
  );
  db.close();
  const before = snapshot(store);

  await assert.rejects(
    migrateStore(store, backup),
    /unsupported old chord table/,
  );
  assert.deepEqual(snapshot(store), before);
  assert.deepEqual(snapshot(backup), before);
});

it("refuses missing stores, existing backups, and identical paths", async (t) => {
  const { backup, folder, store } = await scratch(t);
  const missing = join(folder, "missing.sqlite");
  await assert.rejects(migrateStore(missing, backup), /store does not exist/);
  assert.equal(existsSync(backup), false);

  seed(store);
  const before = snapshot(store);
  await writeFile(backup, "occupied");
  await assert.rejects(migrateStore(store, backup), /already exists/);
  assert.deepEqual(snapshot(store), before);
  await assert.rejects(migrateStore(store, store), /different file/);
  assert.deepEqual(snapshot(store), before);
});

it("rolls back earlier updates after a late document failure", async (t) => {
  const { backup, store } = await scratch(t);
  seed(store);
  const db = new DatabaseSync(store);
  db.exec(`CREATE TRIGGER fail_threshold_document
    BEFORE UPDATE ON chord_documents
    WHEN OLD.id = 7
    BEGIN
      SELECT RAISE(ABORT, 'forced later failure');
    END;`);
  db.close();
  const before = snapshot(store);

  await assert.rejects(migrateStore(store, backup), /forced later failure/);
  assert.deepEqual(snapshot(store), before);
  assert.deepEqual(snapshot(backup), before);
});
