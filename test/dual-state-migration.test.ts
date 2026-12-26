import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  backup as sqliteBackup,
  DatabaseSync,
  type SQLOutputValue,
} from "node:sqlite";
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
  type DualStateOptions,
  evaluateDualStateCopy,
  type HistoryMode,
  NEW_KIND,
  NEW_PLUGIN,
  NEW_VALUE,
  OLD_KIND,
  OLD_PLUGIN,
  OLD_VALUE,
  preflightDualStateCopy,
  type ThresholdPair,
} from "../docs/evaluate-dual-state-migration.ts";
import { messages } from "../messages.ts";
import server, { renameSettingsThing } from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const OLD_ID = "11111111-1111-4111-8111-111111111111";
const NEW_ID = "22222222-2222-4222-8222-222222222222";
const EXTRA_ID = "33333333-3333-4333-8333-333333333333";
const ROOT_WORKSPACE = "root-fixture";
const THINGS = "pi.things.store:pi.things.things";
const PLACES = "pi.things.store:pi.things.places";
const DEFAULT_PAIR: ThresholdPair = { backgroundKiB: 512, blockingKiB: 768 };
const OTHER_PAIR: ThresholdPair = { backgroundKiB: 256, blockingKiB: 1024 };
const OPTIONS: DualStateOptions = {
  oldThing: OLD_ID,
  newThing: NEW_ID,
  rootWorkspace: ROOT_WORKSPACE,
};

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

async function makeOldThing(
  k: KindServer<typeof CompactionSettingsKind>,
  fixed = false,
): Promise<ThingId> {
  return k.things.make(
    {
      kind: OldSettingsKind.name,
      workspace: k.pi,
      name: "Old customized name",
      input: OTHER_PAIR,
      by: { kind: "plugin", plugin: oldPlugin.name },
      ...(fixed ? { fixed: true as const } : {}),
    },
    context,
  );
}

it("public harness validates survivor configure and rename with dual rows present", async () => {
  const k = await publicHarness();
  try {
    const survivor = await seededSurvivor(k);
    const old = await makeOldThing(k);
    assert.notEqual(old, survivor);
    const ann = await k.person("Ann");
    await k.role(
      k.pi,
      survivor,
      { kind: "person", person: ann.person },
      "admin",
    );
    await k.holding(ann, k.pi, survivor, async (ref, ctx) => {
      await ref.configure!({ backgroundKiB: 256 }, ctx);
      assert.equal(ref.backgroundKiB!.value, 256);
      assert.equal(ref.blockingKiB!.value, 768);
      await assert.rejects(
        ref.configure!({ backgroundKiB: 1024, blockingKiB: 512 }, ctx),
        /background must be smaller than blocking/,
      );
      assert.equal(ref.backgroundKiB!.value, 256);
      assert.equal(ref.blockingKiB!.value, 768);
    });

    await k.things.rename(
      { thing: survivor, name: "Compaction thresholds" },
      context,
    );
    assert.equal(await k.host.root(renameSettingsThing, context), true);
    assert.equal(
      (await k.things.thing(survivor, context))?.name,
      SETTINGS_NAME,
    );
    await k.things.rename(
      { thing: survivor, name: "My customized survivor" },
      context,
    );
    assert.equal(await k.host.root(renameSettingsThing, context), true);
    assert.equal(
      (await k.things.thing(survivor, context))?.name,
      "My customized survivor",
    );
    assert.equal((await k.things.thing(old, context))?.kind, OLD_KIND);
  } finally {
    await k.close();
  }
});

it("public non-fixed old removal and no-seed reload cannot reseed or replace the survivor", async () => {
  const k = await publicHarness();
  try {
    const survivor = await seededSurvivor(k);
    const old = await makeOldThing(k);
    assert.equal((await k.things.thing(old, context))?.kind, OLD_KIND);
    await k.things.remove({ workspace: k.pi, thing: old }, context);
    assert.equal(await k.things.thing(old, context), undefined);
    assert.equal(await k.things.placeOf(old, context), undefined);
    assert.equal((await k.things.thing(survivor, context))?.kind, NEW_KIND);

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

it("public removal refuses a fixed old row without changing either thing", async () => {
  const k = await publicHarness();
  try {
    const survivor = await seededSurvivor(k);
    const old = await makeOldThing(k, true);
    await assert.rejects(
      k.things.remove({ workspace: k.pi, thing: old }, context),
      /fixed in its workspace/,
    );
    assert.equal((await k.things.thing(old, context))?.kind, OLD_KIND);
    assert.equal((await k.things.thing(survivor, context))?.kind, NEW_KIND);
  } finally {
    await k.close();
  }
});

type Row = Record<string, SQLOutputValue>;
type FixtureOptions = {
  readonly oldName?: string;
  readonly newName?: string;
  readonly oldPair?: ThresholdPair;
  readonly newPair?: ThresholdPair;
  readonly oldHistory?: HistoryMode;
  readonly newHistory?: HistoryMode;
  readonly oldFixed?: boolean;
  readonly newFixed?: boolean;
  readonly oldSeq?: number;
  readonly newSeq?: number;
  readonly lastSeq?: number;
  readonly oldRevision?: number;
  readonly newRevision?: number;
  readonly olderOldBase?: {
    readonly seq: number;
    readonly pair: ThresholdPair;
  };
};

const SCHEMA = `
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
    fixed INTEGER NOT NULL CHECK (fixed IN (0, 1)),
    madeBy TEXT NOT NULL,
    madeByKey TEXT NOT NULL,
    view TEXT NOT NULL,
    PRIMARY KEY (thing)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE "${PLACES}" (
    thing TEXT NOT NULL,
    workspace TEXT NOT NULL,
    kind TEXT NOT NULL,
    PRIMARY KEY (thing)
  ) STRICT, WITHOUT ROWID;
`;

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const all = (
  db: DatabaseSync,
  sql: string,
  ...params: SQLOutputValue[]
): Row[] =>
  (db.prepare(sql).all(...params) as Row[]).map((row) => ({ ...row }));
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
    ["thing", "kind", "name", "fixed", "madeBy", "madeByKey", "view"],
    [
      id,
      kind,
      name,
      fixed ? 1 : 0,
      JSON.stringify({ kind: "plugin", plugin: owner }),
      `plugin/${owner}`,
      `${owner}.settings-view`,
    ],
  );
  insertRow(
    db,
    PLACES,
    ["thing", "workspace", "kind"],
    [id, ROOT_WORKSPACE, kind],
  );
}

function insertBase(
  db: DatabaseSync,
  documentId: number,
  seq: number,
  pair: ThresholdPair,
  version = 1,
): void {
  insertRow(
    db,
    "chord_revisions",
    ["document_id", "seq", "kind", "version", "content"],
    [documentId, seq, "base", version, JSON.stringify({ value: pair })],
  );
}

function dropRevisionKey(db: DatabaseSync): void {
  db.exec(`
    ALTER TABLE chord_revisions RENAME TO chord_revisions_keyed;
    CREATE TABLE chord_revisions (
      document_id INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('base', 'delta')),
      version INTEGER NOT NULL,
      content TEXT NOT NULL
    ) STRICT;
    INSERT INTO chord_revisions SELECT * FROM chord_revisions_keyed;
    DROP TABLE chord_revisions_keyed;
  `);
}

function insertDocument(
  db: DatabaseSync,
  id: number,
  valueName: string,
  thing: string,
  history: HistoryMode,
  pair: ThresholdPair,
  seq: number,
  revision: number,
  retiredAt: number | null = null,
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
      retiredAt,
      null,
      revision,
      1,
      `${valueName}-form`,
      null,
    ],
  );
  insertBase(db, id, seq, pair);
}

function seed(store: string, options: FixtureOptions): void {
  const db = new DatabaseSync(store);
  try {
    db.exec(SCHEMA);
    insertRow(
      db,
      "chord_meta",
      ["singleton", "last_seq", "next_id", "outbox", "outbox_floor"],
      [1, options.lastSeq ?? 20, 50, 0, 0],
    );
    insertThing(
      db,
      OLD_ID,
      OLD_KIND,
      options.oldName ?? SETTINGS_NAME,
      options.oldFixed ?? false,
    );
    insertThing(
      db,
      NEW_ID,
      NEW_KIND,
      options.newName ?? SETTINGS_NAME,
      options.newFixed ?? false,
    );
    const oldSeq = options.oldSeq ?? 10;
    const newSeq = options.newSeq ?? 11;
    insertDocument(
      db,
      7,
      OLD_VALUE,
      OLD_ID,
      options.oldHistory ?? "none",
      options.oldPair ?? DEFAULT_PAIR,
      oldSeq,
      options.oldRevision ?? (options.olderOldBase === undefined ? 1 : 2),
    );
    if (options.olderOldBase !== undefined) {
      insertBase(db, 7, options.olderOldBase.seq, options.olderOldBase.pair);
    }
    insertDocument(
      db,
      8,
      NEW_VALUE,
      NEW_ID,
      options.newHistory ?? "none",
      options.newPair ?? DEFAULT_PAIR,
      newSeq,
      options.newRevision ?? 1,
    );
  } finally {
    db.close();
  }
}

function byJson(left: Row, right: Row): number {
  const a = JSON.stringify(left) ?? "";
  const b = JSON.stringify(right) ?? "";
  return a < b ? -1 : a > b ? 1 : 0;
}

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

function query(path: string, sql: string, ...params: SQLOutputValue[]): Row[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return all(db, sql, ...params);
  } finally {
    db.close();
  }
}

async function scratch(
  t: TestContext,
  options: FixtureOptions = {},
  prepare?: (db: DatabaseSync) => void,
): Promise<{ readonly copyPath: string; readonly backupPath: string }> {
  const folder = await mkdtemp(join(tmpdir(), "dual-state-migration-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const copyPath = join(folder, "copy.sqlite");
  const backupPath = join(folder, "operator-backup.sqlite");
  seed(copyPath, options);
  const db = new DatabaseSync(copyPath);
  try {
    prepare?.(db);
  } finally {
    db.close();
  }
  const source = new DatabaseSync(copyPath);
  try {
    await sqliteBackup(source, backupPath);
  } finally {
    source.close();
  }
  assert.deepEqual(snapshot(backupPath), snapshot(copyPath));
  return { copyPath, backupPath };
}

function openCopy(paths: {
  readonly copyPath: string;
  readonly backupPath: string;
}) {
  return {
    copy: new DatabaseSync(paths.copyPath),
    backup: new DatabaseSync(paths.backupPath, { readOnly: true }),
  };
}

function assertPreflightRefusal(
  paths: { readonly copyPath: string; readonly backupPath: string },
  before: unknown,
  expected: RegExp,
): void {
  const { backup, copy } = openCopy(paths);
  try {
    assert.throws(() => preflightDualStateCopy(copy, OPTIONS), expected);
    assert.deepEqual(snapshot(paths.copyPath), before);
    assert.deepEqual(snapshot(paths.backupPath), before);
  } finally {
    copy.close();
    backup.close();
  }
}

it("evaluates equal dual rows and documents while preserving the verified backup", async (t) => {
  const paths = await scratch(t);
  const before = snapshot(paths.copyPath);
  const { backup, copy } = openCopy(paths);
  try {
    const plan = preflightDualStateCopy(copy, OPTIONS);
    assert.deepEqual(plan.requiredChoices, []);
    assert.equal(plan.old.thing, OLD_ID);
    assert.equal(plan.new.thing, NEW_ID);
    assert.deepEqual(plan.old.pair, DEFAULT_PAIR);
    assert.deepEqual(plan.new.pair, DEFAULT_PAIR);
    const result = evaluateDualStateCopy(copy, backup, OPTIONS);
    assert.equal(result.status, "evaluated-copy");
    assert.equal(result.survivor.thing, NEW_ID);
    assert.equal(result.survivor.documentId, 8);
    assert.equal(result.survivor.revision, 1);
    assert.deepEqual(result.survivor.pair, DEFAULT_PAIR);
    assert.equal(result.digests.before, result.digests.backup);
    assert.notEqual(result.digests.after, result.digests.before);
    assert.equal(
      query(
        paths.copyPath,
        `SELECT * FROM ${quote(THINGS)} WHERE thing = ?`,
        OLD_ID,
      ).length,
      0,
    );
    assert.equal(
      query(
        paths.copyPath,
        `SELECT * FROM ${quote(THINGS)} WHERE thing = ?`,
        NEW_ID,
      ).length,
      1,
    );
    assert.equal(
      query(paths.copyPath, "SELECT * FROM chord_documents WHERE id = 7")
        .length,
      0,
    );
    assert.equal(
      query(paths.backupPath, "SELECT * FROM chord_documents WHERE id = 7")
        .length,
      1,
    );
    assert.deepEqual(snapshot(paths.backupPath), before);
  } finally {
    copy.close();
    backup.close();
  }
});

it("refuses competing current pairs until preflight is followed by an explicit choice", async (t) => {
  const paths = await scratch(t, { oldPair: OTHER_PAIR });
  const before = snapshot(paths.copyPath);
  const { backup, copy } = openCopy(paths);
  try {
    assert.deepEqual(preflightDualStateCopy(copy, OPTIONS).requiredChoices, [
      "pair",
    ]);
    await assert.rejects(
      async () => evaluateDualStateCopy(copy, backup, OPTIONS),
      /competing current pair values require an explicit choice/,
    );
    assert.deepEqual(snapshot(paths.copyPath), before);
    assert.deepEqual(snapshot(paths.backupPath), before);
  } finally {
    copy.close();
    backup.close();
  }
});

it("uses the new chain identity and a fresh revision when the old pair is chosen", async (t) => {
  const paths = await scratch(t, {
    oldPair: OTHER_PAIR,
    newSeq: 20,
    lastSeq: 11,
  });
  const before = snapshot(paths.backupPath);
  const { backup, copy } = openCopy(paths);
  try {
    const result = evaluateDualStateCopy(copy, backup, {
      ...OPTIONS,
      choices: { pair: "old" },
    });
    assert.equal(result.survivor.thing, NEW_ID);
    assert.equal(result.survivor.documentId, 8);
    assert.equal(result.survivor.revision, 2);
    assert.equal(result.survivor.baseSeq, 21);
    assert.deepEqual(result.survivor.pair, OTHER_PAIR);
    const revisions = query(
      paths.copyPath,
      "SELECT seq, content FROM chord_revisions WHERE document_id = 8 ORDER BY seq",
    );
    assert.equal(revisions.length, 1);
    assert.equal(revisions[0]!.seq, 21);
    assert.deepEqual(
      JSON.parse(String(revisions[0]!.content)).value,
      OTHER_PAIR,
    );
    assert.equal(
      oneValue(paths.copyPath, "SELECT last_seq FROM chord_meta"),
      22,
    );
    assert.deepEqual(snapshot(paths.backupPath), before);
    assert.equal(
      oneValue(
        paths.backupPath,
        "SELECT revision FROM chord_documents WHERE id = 8",
      ),
      1,
    );
  } finally {
    copy.close();
    backup.close();
  }
});

function oneValue(path: string, sql: string): SQLOutputValue {
  const row = query(path, sql)[0];
  assert.ok(row);
  return Object.values(row)[0]!;
}

for (const choice of ["new", "old"] as const) {
  it(`requires and applies the ${choice} customized name choice`, async (t) => {
    const paths = await scratch(t, {
      oldName: "Old customized name",
      newName: "New customized name",
    });
    const before = snapshot(paths.copyPath);
    const { backup, copy } = openCopy(paths);
    try {
      assert.deepEqual(preflightDualStateCopy(copy, OPTIONS).requiredChoices, [
        "name",
      ]);
      await assert.rejects(
        async () => evaluateDualStateCopy(copy, backup, OPTIONS),
        /competing current name values require an explicit choice/,
      );
      assert.deepEqual(snapshot(paths.copyPath), before);
      const result = evaluateDualStateCopy(copy, backup, {
        ...OPTIONS,
        choices: { name: choice },
      });
      assert.equal(
        result.survivor.name,
        choice === "old" ? "Old customized name" : "New customized name",
      );
      assert.equal(result.survivor.thing, NEW_ID);
      assert.deepEqual(snapshot(paths.backupPath), before);
    } finally {
      copy.close();
      backup.close();
    }
  });
}

for (const history of ["none", "latest", "rewindable"] as const) {
  it(`loads the latest base and retires ${history} old history correctly`, async (t) => {
    const paths = await scratch(t, {
      oldHistory: history,
      newHistory: "rewindable",
      olderOldBase: { seq: 5, pair: OTHER_PAIR },
    });
    const before = snapshot(paths.backupPath);
    const { backup, copy } = openCopy(paths);
    try {
      const plan = preflightDualStateCopy(copy, OPTIONS);
      assert.deepEqual(plan.old.pair, DEFAULT_PAIR);
      assert.equal(plan.old.baseSeq, 10);
      const result = evaluateDualStateCopy(copy, backup, OPTIONS);
      assert.equal(result.retired.history, history);
      const document = query(
        paths.copyPath,
        "SELECT retired_at FROM chord_documents WHERE id = 7",
      )[0];
      const revisions = query(
        paths.copyPath,
        "SELECT seq FROM chord_revisions WHERE document_id = 7 ORDER BY seq",
      );
      if (history === "none") {
        assert.equal(document, undefined);
        assert.equal(revisions.length, 0);
      } else {
        assert.equal(document?.retired_at, 21);
        assert.equal(revisions.length, history === "latest" ? 0 : 2);
      }
      assert.equal(
        query(
          paths.copyPath,
          "SELECT retired_at FROM chord_documents WHERE id = 8",
        )[0]?.retired_at,
        null,
      );
      assert.deepEqual(snapshot(paths.backupPath), before);
    } finally {
      copy.close();
      backup.close();
    }
  });
}

it("refuses a duplicate live document address without changing the snapshots", async (t) => {
  const paths = await scratch(t, {}, (db) => {
    db.exec("DROP INDEX chord_documents_live");
    insertDocument(db, 9, NEW_VALUE, NEW_ID, "none", OTHER_PAIR, 12, 1);
  });
  const before = snapshot(paths.copyPath);
  const { backup, copy } = openCopy(paths);
  try {
    await assert.rejects(
      async () => evaluateDualStateCopy(copy, backup, OPTIONS),
      /live chord document address collision/,
    );
    assert.deepEqual(snapshot(paths.copyPath), before);
    assert.deepEqual(snapshot(paths.backupPath), before);
  } finally {
    copy.close();
    backup.close();
  }
});

it("refuses an additional old thing identity", async (t) => {
  const paths = await scratch(t, {}, (db) => {
    insertThing(db, EXTRA_ID, OLD_KIND, "Extra old", false);
  });
  assertPreflightRefusal(
    paths,
    snapshot(paths.copyPath),
    new RegExp(`additional old thing identity: ${EXTRA_ID}`),
  );
});

it("refuses an additional new place identity", async (t) => {
  const paths = await scratch(t, {}, (db) => {
    insertRow(
      db,
      PLACES,
      ["thing", "workspace", "kind"],
      [EXTRA_ID, ROOT_WORKSPACE, NEW_KIND],
    );
  });
  assertPreflightRefusal(
    paths,
    snapshot(paths.copyPath),
    new RegExp(`additional new place identity: ${EXTRA_ID}`),
  );
});

it("refuses an additional old document identity", async (t) => {
  const paths = await scratch(t, {}, (db) => {
    insertDocument(db, 9, OLD_VALUE, EXTRA_ID, "none", OTHER_PAIR, 12, 1);
  });
  assertPreflightRefusal(
    paths,
    snapshot(paths.copyPath),
    /additional old document identity at live address: 9/,
  );
});

it("refuses a retired target at the new document identity", async (t) => {
  const paths = await scratch(t, {}, (db) => {
    insertDocument(
      db,
      9,
      NEW_VALUE,
      NEW_ID,
      "rewindable",
      OTHER_PAIR,
      12,
      1,
      15,
    );
  });
  assertPreflightRefusal(
    paths,
    snapshot(paths.copyPath),
    /additional new document identity at retired target: 9/,
  );
});

it("refuses a duplicate document revision sequence", async (t) => {
  const paths = await scratch(t, {}, (db) => {
    dropRevisionKey(db);
    insertBase(db, 8, 11, OTHER_PAIR);
  });
  assertPreflightRefusal(
    paths,
    snapshot(paths.copyPath),
    /revision sequence collision for document 8 at seq 11/,
  );
});

for (const label of ["old", "new"] as const) {
  for (const key of ["plugin", "thing"] as const) {
    const identity = key === "thing" ? "thing ID" : "plugin identity";
    it(`refuses pending ${label} writes keyed by ${identity}`, async (t) => {
      const paths = await scratch(t, {}, (db) => {
        const plugin = label === "old" ? OLD_PLUGIN : NEW_PLUGIN;
        const writes =
          key === "plugin"
            ? { owner: `${plugin}.thresholds` }
            : { thing: label === "old" ? OLD_ID : NEW_ID };
        insertRow(
          db,
          "chord_outbox",
          ["seq", "format", "next_id", "writes"],
          [21, 1, 50, JSON.stringify(writes)],
        );
      });
      const before = snapshot(paths.copyPath);
      const { backup, copy } = openCopy(paths);
      try {
        await assert.rejects(
          async () => evaluateDualStateCopy(copy, backup, OPTIONS),
          new RegExp(`pending ${label} writes`),
        );
        assert.deepEqual(snapshot(paths.copyPath), before);
        assert.deepEqual(snapshot(paths.backupPath), before);
      } finally {
        copy.close();
        backup.close();
      }
    });
  }
}

it("rolls back the full snapshot after a late old-row removal failure", async (t) => {
  const paths = await scratch(
    t,
    {
      oldName: "Old customized name",
      newName: "New customized name",
      oldPair: OTHER_PAIR,
    },
    (db) => {
      db.exec(`CREATE TRIGGER fail_old_thing_removal
        BEFORE DELETE ON ${quote(THINGS)}
        WHEN OLD.thing = '${OLD_ID}'
        BEGIN
          SELECT RAISE(ABORT, 'forced late removal failure');
        END;`);
    },
  );
  const before = snapshot(paths.copyPath);
  const { backup, copy } = openCopy(paths);
  try {
    await assert.rejects(
      async () =>
        evaluateDualStateCopy(copy, backup, {
          ...OPTIONS,
          choices: { pair: "old", name: "old" },
        }),
      /forced late removal failure/,
    );
    assert.deepEqual(snapshot(paths.copyPath), before);
    assert.deepEqual(snapshot(paths.backupPath), before);
  } finally {
    copy.close();
    backup.close();
  }
});

it("refuses a rerun after success without changing either snapshot", async (t) => {
  const paths = await scratch(t);
  const original = snapshot(paths.backupPath);
  const { backup, copy } = openCopy(paths);
  try {
    evaluateDualStateCopy(copy, backup, OPTIONS);
    const after = snapshot(paths.copyPath);
    await assert.rejects(
      async () => evaluateDualStateCopy(copy, backup, OPTIONS),
      /operator-held backup does not match the evaluation copy/,
    );
    assert.deepEqual(snapshot(paths.copyPath), after);
    assert.deepEqual(snapshot(paths.backupPath), original);
  } finally {
    copy.close();
    backup.close();
  }
});

it("refuses an operator backup that differs from the copy", async (t) => {
  const paths = await scratch(t);
  const original = snapshot(paths.backupPath);
  const db = new DatabaseSync(paths.copyPath);
  try {
    db.prepare(
      `UPDATE ${quote(THINGS)} SET name = 'Changed after backup' WHERE thing = ?`,
    ).run(NEW_ID);
  } finally {
    db.close();
  }
  const before = snapshot(paths.copyPath);
  const { backup, copy } = openCopy(paths);
  try {
    await assert.rejects(
      async () => evaluateDualStateCopy(copy, backup, OPTIONS),
      /operator-held backup does not match the evaluation copy/,
    );
    assert.deepEqual(snapshot(paths.copyPath), before);
    assert.deepEqual(snapshot(paths.backupPath), original);
  } finally {
    copy.close();
    backup.close();
  }
});

it("requires explicit copy-only internal removal for a fixed old row", async (t) => {
  const paths = await scratch(t, { oldFixed: true });
  const before = snapshot(paths.copyPath);
  const { backup, copy } = openCopy(paths);
  try {
    await assert.rejects(
      async () => evaluateDualStateCopy(copy, backup, OPTIONS),
      /old thing is fixed: public removal is refused/,
    );
    assert.deepEqual(snapshot(paths.copyPath), before);
    const result = evaluateDualStateCopy(copy, backup, {
      ...OPTIONS,
      allowFixedCopyRemoval: true,
    });
    assert.equal(result.retired.fixed, true);
    assert.equal(result.survivor.thing, NEW_ID);
    assert.equal(
      query(
        paths.copyPath,
        `SELECT * FROM ${quote(THINGS)} WHERE thing = ?`,
        OLD_ID,
      ).length,
      0,
    );
    assert.deepEqual(snapshot(paths.backupPath), before);
  } finally {
    copy.close();
    backup.close();
  }
});
