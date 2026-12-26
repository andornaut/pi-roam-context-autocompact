import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants, DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import {
  BACKGROUND_CONTEXT as context,
  defineFacet,
  editor,
  method,
  obj,
  opt,
  plugin,
  type ThingId,
  until,
  viewer,
} from "@earendil-works/pi-roam/v1";
import { OneThing, thingServer } from "@earendil-works/pi-roam/v1/server";
import {
  type KindServer,
  kindServer,
  within,
} from "@earendil-works/pi-roam/v1/testing";

import {
  CompactionSettingsKind,
  CompactionThresholds,
  CompactionThresholdsChange,
  SETTINGS_NAME,
  ThresholdKiB,
} from "../contract.ts";
import {
  type BackupOptions,
  createBackup,
  type EvaluationOptions,
  migrateStore,
  NEW_KIND,
  NEW_PLUGIN,
  NEW_VALUE,
  OLD_KIND,
  OLD_PLUGIN,
  OLD_VALUE,
  parseCommandLine,
  postflightStore,
  preflightDatabase,
  preflightStore,
  restoreCopy,
  type ThresholdPair,
  verifyBackup,
  verifyBackupPair,
} from "../docs/evaluate-fixed-row-removal.ts";
import { messages } from "../messages.ts";
import server from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const OLD_ID = "11111111-1111-4111-8111-111111111111";
const NEW_ID = "22222222-2222-4222-8222-222222222222";
const EXTRA_ID = "33333333-3333-4333-8333-333333333333";
const ROOT_WORKSPACE = "44444444-4444-4444-8444-444444444444";
const OLD_SOURCE = "git:synthetic/old-pi-roam-context-autocompact";
const NEW_SOURCE = "git:synthetic/new-context-autocompact";
const THINGS = "pi.things.store:pi.things.things";
const PLACES = "pi.things.store:pi.things.places";
const KIND_FORMS = "pi.things.store:pi.things.kind-forms";
const ROLES = "pi.things.store:pi.things.roles";
const PLUGIN_STATE = "pi.plugin-state.store:pi.plugin-state.source-records";
const DEFAULT_PAIR: ThresholdPair = { backgroundKiB: 512, blockingKiB: 768 };
const OTHER_PAIR: ThresholdPair = { backgroundKiB: 256, blockingKiB: 1024 };
const CUSTOM_NAME = "Synthetic customized thresholds";

const oldPlugin = plugin(OLD_PLUGIN);
const OldSettingsKind = oldPlugin.thing("settings", {
  version: 1,
  state: { backgroundKiB: ThresholdKiB, blockingKiB: ThresholdKiB },
  methods: {
    configure: method(CompactionThresholdsChange, CompactionThresholds),
  },
  ticks: {
    read: {
      label: messages.message("tickRead"),
      gives: ["backgroundKiB", "blockingKiB"],
      atLeast: viewer,
    },
    edit: {
      label: messages.message("tickEdit"),
      for: "people",
      gives: ["read", "configure"],
      atLeast: editor,
    },
  },
  input: obj({
    backgroundKiB: opt(ThresholdKiB),
    blockingKiB: opt(ThresholdKiB),
  }),
});
const OldThresholds = oldPlugin.thingValue(OldSettingsKind, "thresholds", {
  version: 1,
  schema: CompactionThresholds,
  empty: DEFAULT_PAIR,
});

// Deliberately no seed: this is the proposed old-kind maintenance registration.
const oldMaintenanceServer = defineFacet((host) => {
  thingServer(host, OldSettingsKind, {
    values: [OldThresholds],
    implement: ({ self, thing }) => {
      const value = OldThresholds.at(self, thing);
      const stored = value.value;
      return {
        backgroundKiB: () =>
          self.derive([stored], ([now]) => now.backgroundKiB),
        blockingKiB: () => self.derive([stored], ([now]) => now.blockingKiB),
        configure: async (change, ctx) => {
          let written = { ...DEFAULT_PAIR };
          await value.update((now) => {
            written = {
              backgroundKiB: change.backgroundKiB ?? now.backgroundKiB,
              blockingKiB: change.blockingKiB ?? now.blockingKiB,
            };
            return written;
          }, ctx);
          return written;
        },
      };
    },
    making: async ({ input, thing }, ctx) => {
      await OldThresholds.start(
        thing,
        {
          backgroundKiB: input.backgroundKiB ?? DEFAULT_PAIR.backgroundKiB,
          blockingKiB: input.blockingKiB ?? DEFAULT_PAIR.blockingKiB,
        },
        ctx,
      );
    },
  });
});

async function publicHarness(): Promise<
  KindServer<typeof CompactionSettingsKind>
> {
  return kindServer(
    { name: NEW_PLUGIN, root: ROOT, server },
    CompactionSettingsKind,
    context,
    [{ name: OLD_PLUGIN, facet: oldMaintenanceServer }],
  );
}

async function seededSurvivor(
  k: KindServer<typeof CompactionSettingsKind>,
): Promise<ThingId> {
  return k.host.root(async (ctx) => {
    const one = await ctx.get(OneThing, {
      kind: CompactionSettingsKind.name,
    });
    return until(
      one.thing,
      (thing) => thing !== "",
      within("the new seeded Settings thing", ctx),
    );
  }, context);
}

// Synthetic non-fixed public-harness evidence only. This is not fixed-row SQL or deployed proof.
it("current plugin public harness does not reseed a removed old kind", async () => {
  const k = await publicHarness();
  try {
    const survivor = await seededSurvivor(k);
    const old = await k.things.make(
      {
        kind: OldSettingsKind.name,
        workspace: k.pi,
        name: "Synthetic old settings",
        input: OTHER_PAIR,
        by: { kind: "plugin", plugin: oldPlugin.name },
      },
      context,
    );
    assert.equal((await k.things.thing(old, context))?.kind, OLD_KIND);
    await k.things.remove({ workspace: k.pi, thing: old }, context);
    await k.world.reload(OLD_PLUGIN, context);
    await k.reload();
    const places = await k.things.placesIn(k.pi, context);
    assert.equal(places.filter((row) => row.kind === OLD_KIND).length, 0);
    assert.deepEqual(
      places.filter((row) => row.kind === NEW_KIND).map((row) => row.thing),
      [survivor],
    );
    assert.equal((await k.things.thing(survivor, context))?.kind, NEW_KIND);
  } finally {
    await k.close();
  }
});

type Row = Record<string, SQLOutputValue>;
type FixtureHistory = "none" | "latest" | "rewindable";
type FixtureOptions = {
  readonly newName?: string;
  readonly oldName?: string;
  readonly newPair?: ThresholdPair;
  readonly oldPair?: ThresholdPair;
  readonly newHistory?: FixtureHistory;
  readonly oldHistory?: FixtureHistory;
  readonly newRevision?: number;
  readonly oldRevision?: number;
  readonly newFixed?: boolean;
  readonly oldFixed?: boolean;
  readonly failLateDelete?: boolean;
};
type Paths = {
  readonly backup: string;
  readonly folder: string;
  readonly restored: string;
  readonly store: string;
};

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
  CREATE TABLE chord_revisions (
    document_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('base', 'delta')),
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (document_id, seq)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE "${THINGS}" (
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
  CREATE TABLE "${PLACES}" (
    thing TEXT NOT NULL,
    workspace TEXT NOT NULL,
    kind TEXT NOT NULL,
    archivedAt INTEGER NOT NULL DEFAULT 0,
    "$v" INTEGER NOT NULL,
    PRIMARY KEY (thing)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE "${KIND_FORMS}" (
    kind TEXT NOT NULL,
    version INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    ticks TEXT NOT NULL,
    ticks$v INTEGER NOT NULL,
    "$v" INTEGER NOT NULL,
    PRIMARY KEY (kind)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE "${ROLES}" (
    at TEXT NOT NULL,
    partyKey TEXT NOT NULL,
    party TEXT NOT NULL,
    party$v INTEGER NOT NULL,
    role TEXT NOT NULL,
    extras TEXT NOT NULL,
    extras$v INTEGER NOT NULL,
    source TEXT NOT NULL,
    source$v INTEGER NOT NULL,
    sourceKey TEXT NOT NULL,
    by TEXT NOT NULL,
    by$v INTEGER NOT NULL,
    byKey TEXT NOT NULL,
    archivedAt INTEGER NOT NULL DEFAULT 0,
    "$v" INTEGER NOT NULL,
    PRIMARY KEY (at, partyKey)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE "${PLUGIN_STATE}" (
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
    failedRequest TEXT,
    failedWhy TEXT,
    publishedAt INTEGER,
    boundary TEXT,
    boundary$v INTEGER,
    "$v" INTEGER NOT NULL,
    PRIMARY KEY (source)
  ) STRICT, WITHOUT ROWID;
`;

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

function insertThing(
  db: DatabaseSync,
  id: string,
  kind: string,
  name: string,
  fixed: boolean,
): void {
  const owner = kind === OLD_KIND ? OLD_PLUGIN : NEW_PLUGIN;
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
      id,
      kind,
      name,
      "",
      JSON.stringify({ kind: "plugin", plugin: owner }),
      1,
      `plugin/${owner}`,
      10,
      fixed ? 1 : 0,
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
      1,
    ],
  );
  insertRow(
    db,
    PLACES,
    ["thing", "workspace", "kind", "archivedAt", "$v"],
    [id, ROOT_WORKSPACE, kind, 0, 1],
  );
}

function insertBase(
  db: DatabaseSync,
  documentId: number,
  seq: number,
  pair: ThresholdPair,
): void {
  insertRow(
    db,
    "chord_revisions",
    ["document_id", "seq", "kind", "version", "content"],
    [documentId, seq, "base", 1, JSON.stringify({ value: pair })],
  );
}

function insertDocument(
  db: DatabaseSync,
  id: number,
  valueName: string,
  thing: string,
  history: FixtureHistory,
  pair: ThresholdPair,
  seq: number,
  revision = 2,
): void {
  insertRow(
    db,
    "chord_documents",
    [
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
    [
      id,
      valueName,
      "chord",
      valueName,
      thing,
      history,
      seq,
      null,
      null,
      revision,
      1,
      "0123456789abcdef",
      null,
    ],
  );
  insertBase(db, id, seq, pair);
}

const RECORDED_TICKS = {
  version: 1,
  ticks: [
    {
      name: "read",
      for: "all",
      atLeast: {
        people: { rung: "viewer", roles: [] },
        agents: { rung: "viewer", roles: [] },
      },
      here: false,
      gives: ["backgroundKiB", "blockingKiB"],
    },
    {
      name: "edit",
      for: "people",
      atLeast: {
        people: { rung: "editor", roles: [] },
        agents: { rung: "editor", roles: [] },
      },
      here: false,
      gives: ["read", "configure"],
    },
  ],
  override: false,
  placeAtLeast: null,
} as const;

function insertForm(db: DatabaseSync, kind: string): void {
  insertRow(
    db,
    KIND_FORMS,
    ["kind", "version", "fingerprint", "ticks", "ticks$v", "$v"],
    [kind, 0, "", JSON.stringify(RECORDED_TICKS), 1, 1],
  );
}

function seed(store: string, options: FixtureOptions): void {
  const db = new DatabaseSync(store);
  try {
    db.exec(SCHEMA);
    if (options.failLateDelete) {
      db.exec(`
        CREATE TABLE fixture_late_guard (
          kind TEXT NOT NULL REFERENCES ${quote(KIND_FORMS)}(kind) ON DELETE RESTRICT
        ) STRICT;
      `);
    }
    insertRow(db, "chord_store_schema", ["singleton", "version"], [1, 4]);
    insertRow(
      db,
      "chord_meta",
      ["singleton", "last_seq", "next_id", "outbox", "outbox_floor"],
      [1, 20, 50, 0, 0],
    );
    insertThing(
      db,
      OLD_ID,
      OLD_KIND,
      options.oldName ?? SETTINGS_NAME,
      options.oldFixed ?? true,
    );
    insertThing(
      db,
      NEW_ID,
      NEW_KIND,
      options.newName ?? SETTINGS_NAME,
      options.newFixed ?? true,
    );
    insertForm(db, OLD_KIND);
    insertForm(db, NEW_KIND);
    if (options.failLateDelete) {
      insertRow(db, "fixture_late_guard", ["kind"], [OLD_KIND]);
    }
    insertDocument(
      db,
      7,
      OLD_VALUE,
      OLD_ID,
      options.oldHistory ?? "none",
      options.oldPair ?? DEFAULT_PAIR,
      10,
      options.oldRevision ?? 3,
    );
    insertDocument(
      db,
      8,
      NEW_VALUE,
      NEW_ID,
      options.newHistory ?? "none",
      options.newPair ?? DEFAULT_PAIR,
      11,
      options.newRevision ?? 2,
    );
    insertRow(
      db,
      ROLES,
      [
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
      ],
      [
        "workspace-fixture",
        "person:fixture",
        JSON.stringify({ kind: "person", person: "person-fixture" }),
        1,
        "viewer",
        "[]",
        1,
        JSON.stringify({ kind: "manual" }),
        1,
        "manual",
        JSON.stringify({ kind: "manual" }),
        1,
        "manual",
        0,
        1,
      ],
    );
    for (const [owner, source] of [
      [OLD_PLUGIN, OLD_SOURCE],
      [NEW_PLUGIN, NEW_SOURCE],
    ] as const) {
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
        [
          source,
          "app",
          source,
          1,
          "none",
          JSON.stringify([{ plugin: owner, version: "0.1.0" }]),
          1,
          1,
        ],
      );
    }
  } finally {
    db.close();
  }
}

function byJson(left: Row, right: Row): number {
  const a = JSON.stringify(left) ?? "";
  const b = JSON.stringify(right) ?? "";
  return a < b ? -1 : a > b ? 1 : 0;
}

function syntheticSnapshot(path: string): unknown {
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

function query(path: string, sql: string, ...params: SQLOutputValue[]): Row[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return all(db, sql, ...params);
  } finally {
    db.close();
  }
}

function recordStatements(db: DatabaseSync): string[] {
  const statements: string[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    statements.push(sql);
    return prepare(sql);
  }) as DatabaseSync["prepare"];
  return statements;
}

async function scratch(
  t: TestContext,
  options: FixtureOptions = {},
  prepare?: (db: DatabaseSync) => void,
): Promise<Paths> {
  const folder = await mkdtemp(join(tmpdir(), "fixed-row-removal-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const paths = {
    backup: join(folder, "backup.sqlite"),
    folder,
    restored: join(folder, "restored.sqlite"),
    store: join(folder, "disposable.sqlite"),
  };
  seed(paths.store, options);
  if (prepare !== undefined) {
    const db = new DatabaseSync(paths.store);
    try {
      prepare(db);
    } finally {
      db.close();
    }
  }
  return paths;
}

function evaluationOptions(store: string): EvaluationOptions {
  return {
    disposableCopy: true,
    newThing: NEW_ID,
    oldThing: OLD_ID,
    rootWorkspace: ROOT_WORKSPACE,
    store,
  };
}

function backupOptions(paths: Paths): BackupOptions {
  return { ...evaluationOptions(paths.store), backup: paths.backup };
}

function liveEvaluationOptions(store: string): EvaluationOptions {
  return {
    ...evaluationOptions(store),
    disposableCopy: false,
    liveStore: true,
  };
}

function liveBackupOptions(paths: Paths): BackupOptions {
  return { ...liveEvaluationOptions(paths.store), backup: paths.backup };
}

function assertPreflightRefusal(paths: Paths, expected: RegExp): void {
  const before = syntheticSnapshot(paths.store);
  assert.throws(() => preflightStore(evaluationOptions(paths.store)), expected);
  assert.deepEqual(syntheticSnapshot(paths.store), before);
}

it("preflight accepts one base per fixed row without writing", async (t) => {
  const paths = await scratch(t);
  const before = syntheticSnapshot(paths.store);
  const report = preflightStore(evaluationOptions(paths.store));
  assert.equal(report.status, "preflight-ok");
  assert.equal(report.scope, "disposable-server-store-only");
  assert.equal(report.referenceInventory, "targeted-column-allowlist");
  assert.equal(report.comparison, "reviewed-logical-snapshot");
  assert.equal(report.migrationAllowed, true);
  assert.deepEqual(report.differences, []);
  assert.equal(report.old.fixed, true);
  assert.equal(report.new.fixed, true);
  assert.equal(report.old.history, "none");
  assert.equal(report.new.history, "none");
  assert.equal(report.old.revision, 3);
  assert.equal(report.new.revision, 2);
  assert.equal(report.old.revisionCount, 1);
  assert.equal(report.new.revisionCount, 1);
  assert.deepEqual(report.old.pair, DEFAULT_PAIR);
  assert.deepEqual(report.new.pair, DEFAULT_PAIR);
  assert.equal(report.inventory.chordTableReferences, 0);
  assert.equal(report.inventory.documents, 2);
  assert.equal(report.inventory.revisions, 2);
  assert.equal(report.inventory.things, 2);
  assert.deepEqual(syntheticSnapshot(paths.store), before);
});

it("accepts seeded Context things with empty NO_VIEW values", async (t) => {
  const paths = await scratch(t);
  const views = query(
    paths.store,
    `SELECT view FROM ${quote(THINGS)} ORDER BY thing`,
  );
  assert.deepEqual(
    views.map((row) => row.view),
    ["", ""],
  );
  const documents = query(
    paths.store,
    "SELECT meta, host FROM chord_documents",
  );
  assert.equal(
    documents.every((row) => row.meta === null && row.host === null),
    true,
  );
  assert.equal(
    preflightStore(evaluationOptions(paths.store)).migrationAllowed,
    true,
  );
});

it("accepts realistic recorded ticks without a plugin identity", async (t) => {
  const paths = await scratch(t);
  const forms = query(
    paths.store,
    `SELECT ticks FROM ${quote(KIND_FORMS)} ORDER BY kind`,
  );
  assert.equal(forms.length, 2);
  for (const form of forms) {
    assert.deepEqual(JSON.parse(String(form.ticks)), RECORDED_TICKS);
    assert.equal(String(form.ticks).includes(OLD_PLUGIN), false);
    assert.equal(String(form.ticks).includes(NEW_PLUGIN), false);
  }
  assert.equal(
    preflightStore(evaluationOptions(paths.store)).migrationAllowed,
    true,
  );
});

it("refuses a nonempty view and malformed recorded ticks", async (t) => {
  const view = await scratch(t, {}, (db) => {
    db.prepare(
      `UPDATE ${quote(THINGS)} SET view = 'invented-view' WHERE thing = ?`,
    ).run(OLD_ID);
  });
  assertPreflightRefusal(view, /view is not NO_VIEW/);
  const ticks = await scratch(t, {}, (db) => {
    db.prepare(`UPDATE ${quote(KIND_FORMS)} SET ticks = ? WHERE kind = ?`).run(
      JSON.stringify({ ...RECORDED_TICKS, plugin: "invented" }),
      OLD_KIND,
    );
  });
  assertPreflightRefusal(ticks, /recorded ticks has unexpected fields/);
});

for (const label of ["old", "new"] as const) {
  it(`refuses a non-fixed ${label} row`, async (t) => {
    const id = label === "old" ? OLD_ID : NEW_ID;
    const paths = await scratch(t, {}, (db) => {
      db.prepare(`UPDATE ${quote(THINGS)} SET fixed = 0 WHERE thing = ?`).run(
        id,
      );
    });
    assertPreflightRefusal(paths, /kind or fixed value/);
  });
}

const differenceCases = [
  {
    differences: ["pair"],
    name: "pair",
    prepare: (db: DatabaseSync) => {
      db.prepare(
        "UPDATE chord_revisions SET content = ? WHERE document_id = 7 AND seq = 10",
      ).run(JSON.stringify({ value: OTHER_PAIR }));
    },
  },
  {
    differences: ["name"],
    name: "name",
    prepare: (db: DatabaseSync) => {
      db.prepare(`UPDATE ${quote(THINGS)} SET name = ? WHERE thing = ?`).run(
        "Synthetic old name",
        OLD_ID,
      );
    },
  },
  {
    differences: ["name", "pair"],
    name: "name and pair",
    prepare: (db: DatabaseSync) => {
      db.prepare(`UPDATE ${quote(THINGS)} SET name = ? WHERE thing = ?`).run(
        "Synthetic old name",
        OLD_ID,
      );
      db.prepare(
        "UPDATE chord_revisions SET content = ? WHERE document_id = 7 AND seq = 10",
      ).run(JSON.stringify({ value: OTHER_PAIR }));
    },
  },
] as const;

for (const testCase of differenceCases) {
  it(`reports differing ${testCase.name} and refuses migration without overwriting the survivor`, async (t) => {
    const paths = await scratch(t, {}, testCase.prepare);
    const report = preflightStore(evaluationOptions(paths.store));
    assert.deepEqual(report.differences, testCase.differences);
    assert.equal(report.migrationAllowed, false);
    await createBackup(backupOptions(paths));
    const before = syntheticSnapshot(paths.store);
    const backup = syntheticSnapshot(paths.backup);
    assert.throws(
      () => migrateStore(backupOptions(paths)),
      /current fields differ/,
    );
    assert.deepEqual(syntheticSnapshot(paths.store), before);
    assert.deepEqual(syntheticSnapshot(paths.backup), backup);
    assert.equal(
      query(
        paths.store,
        `SELECT name FROM ${quote(THINGS)} WHERE thing = ?`,
        NEW_ID,
      )[0]?.name,
      SETTINGS_NAME,
    );
    assert.deepEqual(
      JSON.parse(
        String(
          query(
            paths.store,
            "SELECT content FROM chord_revisions WHERE document_id = 8 AND seq = 11",
          )[0]?.content,
        ),
      ).value,
      DEFAULT_PAIR,
    );
  });
}

it("refuses a missing old thing and an additional old identity", async (t) => {
  const missing = await scratch(t, {}, (db) => {
    db.prepare(`DELETE FROM ${quote(THINGS)} WHERE thing = ?`).run(OLD_ID);
  });
  assertPreflightRefusal(missing, /expected exactly one old thing/);
  const additional = await scratch(t, {}, (db) => {
    insertThing(db, EXTRA_ID, OLD_KIND, "Additional old", true);
  });
  assertPreflightRefusal(
    additional,
    /unexpected old plugin identity reference/,
  );
});

it("refuses an additional new place and a wrong Root workspace", async (t) => {
  const additional = await scratch(t, {}, (db) => {
    insertRow(
      db,
      PLACES,
      ["thing", "workspace", "kind", "archivedAt", "$v"],
      [EXTRA_ID, ROOT_WORKSPACE, NEW_KIND, 0, 4],
    );
  });
  assertPreflightRefusal(
    additional,
    /unexpected new plugin identity reference/,
  );
  const wrongRoot = await scratch(t, {}, (db) => {
    db.prepare(
      `UPDATE ${quote(PLACES)} SET workspace = 'other-fixture' WHERE thing = ?`,
    ).run(OLD_ID);
  });
  assertPreflightRefusal(wrongRoot, /expected active Root place/);
});

it("refuses zero, two, and non-base revisions", async (t) => {
  const zero = await scratch(t, {}, (db) => {
    db.prepare("DELETE FROM chord_revisions WHERE document_id = 7").run();
  });
  assertPreflightRefusal(
    zero,
    /expected exactly one old base revision, found 0/,
  );
  const two = await scratch(t, {}, (db) => {
    insertBase(db, 7, 12, DEFAULT_PAIR);
  });
  assertPreflightRefusal(
    two,
    /expected exactly one old base revision, found 2/,
  );
  const nonBase = await scratch(t, {}, (db) => {
    db.prepare(
      "UPDATE chord_revisions SET kind = 'delta' WHERE document_id = 7",
    ).run();
  });
  assertPreflightRefusal(nonBase, /old base revision is not a full base/);
});

it("refuses additional document identities", async (t) => {
  const document = await scratch(t, {}, (db) => {
    insertDocument(db, 9, OLD_VALUE, EXTRA_ID, "none", DEFAULT_PAIR, 12);
    db.prepare("UPDATE chord_documents SET retired_at = 15 WHERE id = 9").run();
  });
  assertPreflightRefusal(document, /unexpected old plugin identity reference/);
});

for (const label of ["old", "new"] as const) {
  for (const history of ["latest", "rewindable"] as const) {
    it(`refuses ${history} history on the ${label} document`, async (t) => {
      const paths = await scratch(
        t,
        label === "old" ? { oldHistory: history } : { newHistory: history },
      );
      assertPreflightRefusal(
        paths,
        new RegExp(
          `${label} document history ${history} is refused; only none is supported`,
        ),
      );
    });
  }
}

it("refuses non-positive document revisions", async (t) => {
  const oldZero = await scratch(t, { oldRevision: 0 });
  assertPreflightRefusal(
    oldZero,
    /old document revision must be a positive safe integer/,
  );
  const newNegative = await scratch(t, { newRevision: -1 });
  assertPreflightRefusal(
    newNegative,
    /new document revision must be a positive safe integer/,
  );
});

it("refuses unknown core columns and unsupported schema or history", async (t) => {
  const column = await scratch(t, {}, (db) => {
    db.exec("ALTER TABLE chord_meta ADD COLUMN unexpected TEXT");
  });
  assertPreflightRefusal(column, /chord_meta: schema mismatch/);
  const schema = await scratch(t, {}, (db) => {
    db.prepare("UPDATE chord_store_schema SET version = 5").run();
  });
  assertPreflightRefusal(schema, /unsupported chord schema version/);
  const history = await scratch(t, {}, (db) => {
    db.exec(
      "PRAGMA ignore_check_constraints = ON; " +
        "UPDATE chord_documents SET history = 'unknown' WHERE id = 7",
    );
  });
  assertPreflightRefusal(
    history,
    /old document history unknown is refused; only none is supported/,
  );
});

const referenceCases = [
  {
    expected: /unexpected old thing ID reference/,
    name: "role thing reference",
    prepare: (db: DatabaseSync) => {
      db.prepare(`UPDATE ${quote(ROLES)} SET partyKey = ?`).run(OLD_ID);
    },
  },
  {
    expected: /unexpected new plugin identity reference/,
    name: "cross-identity kind ticks",
    prepare: (db: DatabaseSync) => {
      db.prepare(
        `UPDATE ${quote(KIND_FORMS)} SET ticks = ? WHERE kind = ?`,
      ).run(JSON.stringify({ plugin: NEW_PLUGIN }), OLD_KIND);
    },
  },
  {
    expected: /unexpected old plugin identity reference/,
    name: "chord definition reference",
    prepare: (db: DatabaseSync) => {
      insertRow(
        db,
        "chord_tables",
        ["name", "definition"],
        ["synthetic-table", OLD_PLUGIN],
      );
    },
  },
  {
    expected: /current document address, payload, or retirement state/,
    name: "non-null document metadata",
    prepare: (db: DatabaseSync) => {
      db.prepare("UPDATE chord_documents SET meta = ? WHERE id = 7").run(
        JSON.stringify({ plugin: NEW_PLUGIN }),
      );
    },
  },
  {
    expected: /revision envelope has unexpected fields/,
    name: "unexpected targeted revision content",
    prepare: (db: DatabaseSync) => {
      db.prepare(
        "UPDATE chord_revisions SET content = ? WHERE document_id = 7 AND seq = 10",
      ).run(JSON.stringify({ value: DEFAULT_PAIR, previous: OLD_PLUGIN }));
    },
  },
  {
    expected: /unexpected old thing ID reference/,
    name: "plugin-state thing reference",
    prepare: (db: DatabaseSync) => {
      db.prepare(
        `UPDATE ${quote(PLUGIN_STATE)} SET boundary = ? WHERE source = ?`,
      ).run(JSON.stringify({ thing: OLD_ID }), OLD_SOURCE);
    },
  },
  {
    expected: /mixed old and new plugin-state reference/,
    name: "mixed plugin-state identities",
    prepare: (db: DatabaseSync) => {
      db.prepare(
        `UPDATE ${quote(PLUGIN_STATE)} SET boundary = ? WHERE source = ?`,
      ).run(
        JSON.stringify([
          { plugin: OLD_PLUGIN, version: "0.1.0" },
          { plugin: NEW_PLUGIN, version: "0.1.0" },
        ]),
        OLD_SOURCE,
      );
    },
  },
] as const;

for (const testCase of referenceCases) {
  it(`refuses ${testCase.name}`, async (t) => {
    const paths = await scratch(t, {}, testCase.prepare);
    assertPreflightRefusal(paths, testCase.expected);
  });
}

it("accepts repository source text when the boundary names only the new plugin", async (t) => {
  const paths = await scratch(t, {}, (db) => {
    db.prepare(`DELETE FROM ${quote(PLUGIN_STATE)} WHERE source = ?`).run(
      NEW_SOURCE,
    );
    db.prepare(
      `UPDATE ${quote(PLUGIN_STATE)} SET boundary = ? WHERE source = ?`,
    ).run(
      JSON.stringify([{ plugin: NEW_PLUGIN, version: "0.1.0" }]),
      OLD_SOURCE,
    );
  });
  const row = query(
    paths.store,
    `SELECT source, boundary FROM ${quote(PLUGIN_STATE)}`,
  )[0]!;
  assert.equal(String(row.source).includes(OLD_PLUGIN), true);
  assert.deepEqual(JSON.parse(String(row.boundary)), [
    { plugin: NEW_PLUGIN, version: "0.1.0" },
  ]);
  assert.equal(
    preflightStore(evaluationOptions(paths.store)).migrationAllowed,
    true,
  );
});

it("refuses an unexpected revision envelope even without an identity reference", async (t) => {
  const paths = await scratch(t, {}, (db) => {
    db.prepare(
      "UPDATE chord_revisions SET content = ? WHERE document_id = 7 AND seq = 10",
    ).run(JSON.stringify({ value: DEFAULT_PAIR, previous: "synthetic" }));
  });
  assertPreflightRefusal(paths, /envelope has unexpected fields/);
});

for (const label of ["old", "new"] as const) {
  for (const key of ["plugin", "thing"] as const) {
    it(`refuses pending ${label} writes keyed by ${key}`, async (t) => {
      const identity =
        key === "plugin"
          ? label === "old"
            ? OLD_PLUGIN
            : NEW_PLUGIN
          : label === "old"
            ? OLD_ID
            : NEW_ID;
      const paths = await scratch(t, {}, (db) => {
        insertRow(
          db,
          "chord_outbox",
          ["seq", "format", "next_id", "writes"],
          [21, 1, 50, JSON.stringify({ owner: identity })],
        );
      });
      assertPreflightRefusal(paths, /pending .* write at seq 21/);
    });
  }
}

it("creates and verifies a distinct server-store-only backup", async (t) => {
  const paths = await scratch(t);
  const before = syntheticSnapshot(paths.store);
  const created = await createBackup(backupOptions(paths));
  assert.equal(created.status, "preflight-ok");
  assert.equal(existsSync(paths.backup), true);
  assert.deepEqual(syntheticSnapshot(paths.backup), before);
  assert.deepEqual(syntheticSnapshot(paths.store), before);
  assert.equal(verifyBackup(backupOptions(paths)).migrationAllowed, true);
  assert.equal(verifyBackupPair(backupOptions(paths)).migrationAllowed, true);
  await assert.rejects(
    createBackup(backupOptions(paths)),
    /backup already exists/,
  );
  assert.throws(
    () => verifyBackupPair({ ...backupOptions(paths), backup: paths.store }),
    /paths must be distinct/,
  );
  assert.deepEqual(syntheticSnapshot(paths.store), before);
});

it("refuses a stale backup and leaves both snapshots unchanged", async (t) => {
  const paths = await scratch(t);
  await createBackup(backupOptions(paths));
  const db = new DatabaseSync(paths.store);
  try {
    db.prepare(
      `UPDATE ${quote(THINGS)} SET name = 'Changed after backup' WHERE thing = ?`,
    ).run(NEW_ID);
  } finally {
    db.close();
  }
  const before = syntheticSnapshot(paths.store);
  const backup = syntheticSnapshot(paths.backup);
  assert.throws(
    () => verifyBackupPair(backupOptions(paths)),
    /does not exactly match/,
  );
  assert.throws(
    () => migrateStore(backupOptions(paths)),
    /does not exactly match/,
  );
  assert.deepEqual(syntheticSnapshot(paths.store), before);
  assert.deepEqual(syntheticSnapshot(paths.backup), backup);
});

it("refuses a backup whose reviewed chord metadata differs", async (t) => {
  const paths = await scratch(t);
  await createBackup(backupOptions(paths));
  const db = new DatabaseSync(paths.store);
  try {
    db.prepare("UPDATE chord_meta SET last_seq = 21 WHERE singleton = 1").run();
  } finally {
    db.close();
  }
  const before = syntheticSnapshot(paths.store);
  const backup = syntheticSnapshot(paths.backup);
  assert.throws(
    () => verifyBackupPair(backupOptions(paths)),
    /does not exactly match/,
  );
  assert.deepEqual(syntheticSnapshot(paths.store), before);
  assert.deepEqual(syntheticSnapshot(paths.backup), backup);
});

it("verify-backup rejects foreign key violations", async (t) => {
  const paths = await scratch(t);
  await createBackup(backupOptions(paths));
  const db = new DatabaseSync(paths.backup);
  try {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE fixture_parent (id INTEGER PRIMARY KEY);
      CREATE TABLE fixture_child (
        parent INTEGER REFERENCES fixture_parent(id)
      );
      INSERT INTO fixture_child (parent) VALUES (99);
    `);
  } finally {
    db.close();
  }
  assert.throws(
    () => verifyBackup(backupOptions(paths)),
    /foreign key check failed/,
  );
});

it("migrates and postflights none history while preserving the survivor and backup", async (t) => {
  const paths = await scratch(t, {
    newName: CUSTOM_NAME,
    oldName: CUSTOM_NAME,
  });
  await createBackup(backupOptions(paths));
  const before = syntheticSnapshot(paths.backup);
  const result = migrateStore(backupOptions(paths));
  assert.deepEqual(result, {
    history: "none",
    newThing: NEW_ID,
    oldDocument: "deleted",
    oldThing: OLD_ID,
    status: "evaluated-copy",
  });
  assert.equal(
    query(paths.store, `SELECT * FROM ${quote(THINGS)} WHERE thing = ?`, OLD_ID)
      .length,
    0,
  );
  assert.equal(
    query(paths.store, `SELECT * FROM ${quote(PLACES)} WHERE thing = ?`, OLD_ID)
      .length,
    0,
  );
  assert.equal(
    query(
      paths.store,
      `SELECT * FROM ${quote(KIND_FORMS)} WHERE kind = ?`,
      OLD_KIND,
    ).length,
    0,
  );
  const beforeDb = new DatabaseSync(paths.backup, { readOnly: true });
  const afterDb = new DatabaseSync(paths.store, { readOnly: true });
  try {
    for (const table of [THINGS, PLACES]) {
      assert.deepEqual(
        one(afterDb, `SELECT * FROM ${quote(table)} WHERE thing = ?`, NEW_ID),
        one(beforeDb, `SELECT * FROM ${quote(table)} WHERE thing = ?`, NEW_ID),
      );
    }
    assert.deepEqual(
      one(
        afterDb,
        `SELECT * FROM ${quote(KIND_FORMS)} WHERE kind = ?`,
        NEW_KIND,
      ),
      one(
        beforeDb,
        `SELECT * FROM ${quote(KIND_FORMS)} WHERE kind = ?`,
        NEW_KIND,
      ),
    );
    assert.deepEqual(
      one(afterDb, "SELECT * FROM chord_documents WHERE id = 8"),
      one(beforeDb, "SELECT * FROM chord_documents WHERE id = 8"),
    );
    assert.deepEqual(
      all(
        afterDb,
        "SELECT * FROM chord_revisions WHERE document_id = 8 ORDER BY seq",
      ),
      all(
        beforeDb,
        "SELECT * FROM chord_revisions WHERE document_id = 8 ORDER BY seq",
      ),
    );
    assert.deepEqual(
      one(afterDb, "SELECT * FROM chord_meta"),
      one(beforeDb, "SELECT * FROM chord_meta"),
    );
    assert.deepEqual(
      all(afterDb, `SELECT * FROM ${quote(ROLES)}`),
      all(beforeDb, `SELECT * FROM ${quote(ROLES)}`),
    );
    assert.deepEqual(
      all(afterDb, `SELECT * FROM ${quote(PLUGIN_STATE)}`),
      all(beforeDb, `SELECT * FROM ${quote(PLUGIN_STATE)}`),
    );
  } finally {
    afterDb.close();
    beforeDb.close();
  }
  const oldDocument = query(
    paths.store,
    "SELECT id FROM chord_documents WHERE id = 7",
  )[0];
  const oldRevisions = query(
    paths.store,
    "SELECT seq FROM chord_revisions WHERE document_id = 7 ORDER BY seq",
  );
  assert.equal(oldDocument, undefined);
  assert.equal(oldRevisions.length, 0);
  assert.equal(
    query(paths.store, "SELECT last_seq FROM chord_meta")[0]?.last_seq,
    20,
  );
  assert.deepEqual(syntheticSnapshot(paths.backup), before);
  const migrated = syntheticSnapshot(paths.store);
  const postflight = postflightStore(backupOptions(paths));
  assert.equal(postflight.status, "postflight-ok");
  assert.equal(postflight.history, "none");
  assert.equal(postflight.oldDocument, "deleted");
  assert.equal(postflight.relevantOutboxRows, 0);
  assert.deepEqual(syntheticSnapshot(paths.store), migrated);
  assert.throws(
    () => migrateStore(backupOptions(paths)),
    /expected exactly one old thing/,
  );
  assert.deepEqual(syntheticSnapshot(paths.store), migrated);
  assert.deepEqual(syntheticSnapshot(paths.backup), before);
});

it("preserves unrelated outbox rows but postflight refuses a new relevant row", async (t) => {
  const paths = await scratch(t, {}, (db) => {
    insertRow(
      db,
      "chord_outbox",
      ["seq", "format", "next_id", "writes"],
      [19, 1, 50, JSON.stringify({ owner: "synthetic.unrelated" })],
    );
  });
  await createBackup(backupOptions(paths));
  migrateStore(backupOptions(paths));
  assert.equal(postflightStore(backupOptions(paths)).relevantOutboxRows, 0);
  const db = new DatabaseSync(paths.store);
  try {
    insertRow(
      db,
      "chord_outbox",
      ["seq", "format", "next_id", "writes"],
      [22, 1, 50, JSON.stringify({ thing: NEW_ID })],
    );
  } finally {
    db.close();
  }
  const before = syntheticSnapshot(paths.store);
  assert.throws(
    () => postflightStore(backupOptions(paths)),
    /pending new thing ID write/,
  );
  assert.deepEqual(syntheticSnapshot(paths.store), before);
});

for (const table of [
  "chord_documents",
  "chord_revisions",
  THINGS,
  PLACES,
  KIND_FORMS,
] as const) {
  it(`refuses a trigger on mutated table ${table}`, async (t) => {
    const paths = await scratch(t, {}, (db) => {
      db.exec(`
        CREATE TRIGGER synthetic_mutation_trigger
        BEFORE UPDATE ON ${quote(table)}
        BEGIN
          SELECT RAISE(ABORT, 'synthetic trigger refusal');
        END;
      `);
    });
    assertPreflightRefusal(paths, /unsupported trigger on mutated table/);
  });
}

it("rolls back after a synthetic foreign key refuses the late kind-form delete", async (t) => {
  const paths = await scratch(t, { failLateDelete: true });
  await createBackup(backupOptions(paths));
  const before = syntheticSnapshot(paths.store);
  const backup = syntheticSnapshot(paths.backup);
  assert.throws(
    () => migrateStore(backupOptions(paths)),
    /FOREIGN KEY constraint failed/,
  );
  assert.deepEqual(syntheticSnapshot(paths.store), before);
  assert.deepEqual(syntheticSnapshot(paths.backup), backup);
});

it("proves backup restoration on a separate disposable copy without replacing the store", async (t) => {
  const paths = await scratch(t);
  await createBackup(backupOptions(paths));
  const original = syntheticSnapshot(paths.backup);
  migrateStore(backupOptions(paths));
  const migrated = syntheticSnapshot(paths.store);
  assert.notDeepEqual(migrated, original);
  const result = await restoreCopy({
    ...backupOptions(paths),
    restored: paths.restored,
  });
  assert.equal(result.status, "restore-copy-verified");
  assert.equal(result.scope, "disposable-server-store-only");
  assert.deepEqual(syntheticSnapshot(paths.restored), original);
  assert.deepEqual(syntheticSnapshot(paths.store), migrated);
  assert.deepEqual(syntheticSnapshot(paths.backup), original);
  assert.equal(
    preflightStore(evaluationOptions(paths.restored)).migrationAllowed,
    true,
  );
  assert.throws(
    () => postflightStore({ ...backupOptions(paths), store: paths.restored }),
    /unexpected old thing ID reference/,
  );
  await assert.rejects(
    restoreCopy({ ...backupOptions(paths), restored: paths.restored }),
    /restored copy already exists/,
  );
});

// Synthetic option-wiring evidence only on temporary fixtures. This is not real-store evidence.
it("synthetic liveStore wiring preserves migration and reports live scope", async (t) => {
  const disposable = await scratch(t);
  const live = await scratch(t);
  assert.equal(
    preflightStore(liveEvaluationOptions(live.store)).scope,
    "live-server-store-only",
  );
  const disposableCreated = await createBackup(backupOptions(disposable));
  const liveCreated = await createBackup(liveBackupOptions(live));
  assert.equal(disposableCreated.scope, "disposable-server-store-only");
  assert.equal(liveCreated.scope, "live-server-store-only");
  assert.equal(
    verifyBackup(liveBackupOptions(live)).scope,
    "live-server-store-only",
  );
  assert.equal(
    verifyBackupPair(liveBackupOptions(live)).scope,
    "live-server-store-only",
  );
  const disposableResult = migrateStore(backupOptions(disposable));
  const liveResult = migrateStore(liveBackupOptions(live));
  assert.deepEqual(liveResult, disposableResult);
  assert.deepEqual(
    syntheticSnapshot(live.store),
    syntheticSnapshot(disposable.store),
  );
  assert.deepEqual(
    syntheticSnapshot(live.backup),
    syntheticSnapshot(disposable.backup),
  );
  assert.equal(
    postflightStore(liveBackupOptions(live)).status,
    "postflight-ok",
  );
  const migrated = syntheticSnapshot(live.store);
  assert.throws(
    () => migrateStore(liveBackupOptions(live)),
    /expected exactly one old thing/,
  );
  assert.deepEqual(syntheticSnapshot(live.store), migrated);
  const restored = await restoreCopy({
    ...liveBackupOptions(live),
    restored: live.restored,
  });
  assert.equal(restored.scope, "live-server-store-only");
  assert.equal(restored.status, "restore-copy-verified");
  assert.deepEqual(
    syntheticSnapshot(live.restored),
    syntheticSnapshot(live.backup),
  );
  assert.deepEqual(syntheticSnapshot(live.store), migrated);
});

it("postflight refuses survivor tampering without repairing it", async (t) => {
  const paths = await scratch(t);
  await createBackup(backupOptions(paths));
  migrateStore(backupOptions(paths));
  const db = new DatabaseSync(paths.store);
  try {
    db.prepare(
      `UPDATE ${quote(THINGS)} SET name = 'Tampered survivor' WHERE thing = ?`,
    ).run(NEW_ID);
  } finally {
    db.close();
  }
  const before = syntheticSnapshot(paths.store);
  assert.throws(
    () => postflightStore(backupOptions(paths)),
    /postflight state differs/,
  );
  assert.deepEqual(syntheticSnapshot(paths.store), before);
});

it("does not read same-key different-owner document or revision payloads", async (t) => {
  const paths = await scratch(t, {}, (db) => {
    insertDocument(
      db,
      999,
      "synthetic.other-value",
      OLD_ID,
      "none",
      DEFAULT_PAIR,
      30,
    );
    db.prepare(
      "UPDATE chord_revisions SET content = ? WHERE document_id = 999",
    ).run("unrelated-sensitive-collision-revision");
    db.prepare(
      "UPDATE chord_documents SET meta = ?, host = ? WHERE id = 999",
    ).run(
      "unrelated-sensitive-collision-meta",
      "unrelated-sensitive-collision-host",
    );
  });
  const db = new DatabaseSync(paths.store, { readOnly: true });
  const statements = recordStatements(db);
  try {
    assert.throws(
      () => preflightDatabase(db, evaluationOptions(paths.store)),
      /unexpected old thing ID reference at chord_documents/,
    );
    const payloadReads = statements.filter(
      (sql) =>
        (sql.includes("chord_documents") &&
          (sql.includes('"meta"') || sql.includes('"host"'))) ||
        (sql.includes("chord_revisions") && sql.includes('"content"')),
    );
    assert.equal(payloadReads.length >= 2, true);
    for (const sql of payloadReads) {
      for (const column of ["owner", "namespace", "kind", "key"]) {
        assert.match(sql, new RegExp(`"${column}" = \\?`), sql);
      }
      assert.doesNotMatch(sql, /WHERE key IN \(/, sql);
    }
  } finally {
    db.close();
  }
});

it("authorizer and SQL allowlists exclude unrelated tables and sensitive payloads", async (t) => {
  const paths = await scratch(t, {}, (db) => {
    db.exec(
      "CREATE TABLE unrelated_sentinel (" +
        "id INTEGER PRIMARY KEY, payload TEXT NOT NULL) STRICT",
    );
    insertRow(
      db,
      "unrelated_sentinel",
      ["id", "payload"],
      [1, "unrelated-sensitive-sentinel"],
    );
    insertRow(
      db,
      "chord_revisions",
      ["document_id", "seq", "kind", "version", "content"],
      [999, 99, "base", 1, "unrelated-sensitive-revision"],
    );
    insertRow(
      db,
      "chord_outbox",
      ["seq", "format", "next_id", "writes"],
      [99, 1, 50, "unrelated-sensitive-outbox"],
    );
    db.prepare(
      `UPDATE ${quote(ROLES)} SET party = 'unrelated-sensitive-role'`,
    ).run();
    db.prepare(
      `UPDATE ${quote(PLUGIN_STATE)} SET request = 'unrelated-sensitive-request'`,
    ).run();
  });
  const db = new DatabaseSync(paths.store, { readOnly: true });
  const denied: string[] = [];
  db.setAuthorizer((action, table, column) => {
    if (action === constants.SQLITE_READ && table === "unrelated_sentinel") {
      denied.push(`${table}.${column}`);
      return constants.SQLITE_DENY;
    }
    return constants.SQLITE_OK;
  });
  try {
    assert.throws(() =>
      db.prepare("SELECT payload FROM unrelated_sentinel").get(),
    );
    denied.length = 0;
    const statements = recordStatements(db);
    assert.equal(
      preflightDatabase(db, evaluationOptions(paths.store)).migrationAllowed,
      true,
    );
    assert.deepEqual(denied, []);
    const revisionReads = statements.filter(
      (sql) => sql.includes("chord_revisions") && sql.includes("content"),
    );
    assert.equal(revisionReads.length > 0, true);
    for (const sql of revisionReads) {
      assert.match(
        sql,
        /WHERE document_id IN \(SELECT d\.id FROM chord_documents AS d WHERE/,
        sql,
      );
      for (const column of ["owner", "namespace", "kind", "key"]) {
        assert.match(sql, new RegExp(`"${column}" = \\?`), sql);
      }
    }
    const outboxReads = statements.filter((sql) =>
      sql.includes("FROM chord_outbox"),
    );
    assert.equal(outboxReads.length > 0, true);
    for (const sql of outboxReads) {
      assert.match(
        sql,
        /^SELECT seq FROM chord_outbox WHERE CAST\(writes AS TEXT\) LIKE \?/,
        sql,
      );
      assert.doesNotMatch(sql, /SELECT \*|seq, writes/, sql);
    }
    const pluginStateReads = statements.filter((sql) =>
      sql.includes(PLUGIN_STATE),
    );
    assert.equal(
      pluginStateReads.some(
        (sql) =>
          sql.includes('SELECT "source", "boundary"') &&
          sql.includes('WHERE CAST("boundary" AS TEXT) LIKE ?') &&
          !sql.includes('CAST("source" AS TEXT)'),
      ),
      true,
    );
    assert.equal(
      pluginStateReads.some(
        (sql) =>
          sql.includes('SELECT "source" FROM') &&
          sql.includes('CAST("source" AS TEXT)') &&
          sql.includes('CAST("boundary" AS TEXT)'),
      ),
      true,
    );
    const documentPayloadReads = statements.filter(
      (sql) =>
        sql.includes("chord_documents") &&
        (sql.includes("meta") || sql.includes("host")),
    );
    assert.equal(documentPayloadReads.length > 0, true);
    for (const sql of documentPayloadReads) {
      for (const column of ["owner", "namespace", "kind", "key"]) {
        assert.match(sql, new RegExp(`"${column}" = \\?`), sql);
      }
      assert.doesNotMatch(sql, /WHERE key IN \(/, sql);
    }
    for (const sql of statements) {
      assert.doesNotMatch(
        sql,
        /"party"|"extras"|"by"|"request"|"runningRequest"|"targetPath"/,
        sql,
      );
    }
  } finally {
    db.close();
  }
});

it("refuses wildcard-like identities before any database read", async (t) => {
  const paths = await scratch(t);
  for (const key of ["oldThing", "newThing", "rootWorkspace"] as const) {
    for (const identity of ["%", "_", "not-a-uuid"]) {
      const db = new DatabaseSync(paths.store, { readOnly: true });
      let reads = 0;
      db.setAuthorizer((action) => {
        if (action === constants.SQLITE_READ) {
          reads += 1;
        }
        return constants.SQLITE_OK;
      });
      try {
        assert.throws(
          () =>
            preflightDatabase(db, {
              ...evaluationOptions(paths.store),
              [key]: identity,
            }),
          /canonical UUID/,
        );
        assert.equal(reads, 0);
      } finally {
        db.close();
      }
    }
  }
});

it("CLI requires exactly one attestation on every command", () => {
  const common = [
    "--store",
    "disposable.sqlite",
    "--old-thing",
    OLD_ID,
    "--new-thing",
    NEW_ID,
    "--root-workspace",
    ROOT_WORKSPACE,
  ];
  const commands = [
    "preflight",
    "backup",
    "verify-backup",
    "verify-backup-pair",
    "migrate",
    "postflight",
    "restore",
  ] as const;
  for (const [flag, disposableCopy, liveStore] of [
    ["--disposable-copy", true, false],
    ["--live-store", false, true],
  ] as const) {
    for (const command of commands) {
      const args = [command, ...common, flag];
      if (command !== "preflight") {
        args.push("--backup", "backup.sqlite");
      }
      if (command === "restore") {
        args.push("--restored", "restored.sqlite");
      }
      const request = parseCommandLine(args);
      assert.equal(request.command, command);
      assert.equal(request.options.disposableCopy, disposableCopy);
      assert.equal(request.options.liveStore, liveStore);
    }
  }
  assert.throws(() => parseCommandLine([]), /--live-store/);
  assert.throws(
    () =>
      parseCommandLine(["preflight", ...common.slice(2), "--disposable-copy"]),
    /usage:/,
  );
  assert.throws(() => parseCommandLine(["preflight", ...common]), /usage:/);
  assert.throws(
    () =>
      parseCommandLine([
        "preflight",
        ...common,
        "--disposable-copy",
        "--live-store",
      ]),
    /usage:/,
  );
  for (const flag of ["--disposable-copy", "--live-store"] as const) {
    assert.throws(
      () => parseCommandLine(["preflight", ...common, flag, flag]),
      new RegExp(`duplicate ${flag}`),
    );
  }
  const missing = evaluationOptions("missing.sqlite");
  assert.throws(
    () => preflightStore({ ...missing, disposableCopy: false }),
    /exactly one attestation/,
  );
  assert.throws(
    () => preflightStore({ ...missing, liveStore: true }),
    /mutually exclusive/,
  );
  assert.throws(
    () =>
      preflightStore({ ...missing, disposableCopy: false, liveStore: false }),
    /exactly one attestation/,
  );
});
