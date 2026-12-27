import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  BACKGROUND_CONTEXT as context,
  type Ctx,
  type NativeWatchable,
  type PiRoamPrincipal,
  ThingsList,
  until,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
  type KindServer,
  kindServer,
  within,
} from "@earendil-works/pi-roam/v1/testing";

import {
  CompactionSettingsKind,
  CompactionSettingsKindV1,
} from "../contract.ts";
import { piRoamContextAutocompactPlugin } from "../plugin.ts";
import server, { renameSettingsThing } from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

type ListRow = {
  readonly thing: string;
  readonly name: string;
};

type ListValue = {
  readonly rows: readonly ListRow[];
};

type ListListener = (call: {
  readonly kind: "value";
  readonly value: ListValue;
}) => void | Promise<void>;

/** A list watch that holds an empty value until the test publishes its rows. */
function controlledList(initial: ListValue) {
  let current = initial;
  const listeners = new Set<ListListener>();
  const started = Promise.withResolvers<null>();
  const source = {
    get value(): ListValue {
      return current;
    },
    watch: async (watchContext: { abortSignal?: AbortSignal }) => {
      let activeListener: ListListener | undefined;
      const closed = Promise.withResolvers<{ readonly kind: string }>();
      const onAbort = () => {
        if (activeListener !== undefined) {
          listeners.delete(activeListener);
        }
        closed.resolve({ kind: "aborted" });
      };
      watchContext.abortSignal?.addEventListener("abort", onAbort, {
        once: true,
      });
      return {
        value: current,
        start: (next: ListListener) => {
          activeListener = next;
          listeners.add(next);
          started.resolve(null);
        },
        stop: async () => {
          if (activeListener !== undefined) {
            listeners.delete(activeListener);
          }
          watchContext.abortSignal?.removeEventListener("abort", onAbort);
          closed.resolve({ kind: "stopped" });
          return { kind: "stopped" };
        },
        closed: closed.promise,
      };
    },
  } as unknown as NativeWatchable<ListValue>;
  return {
    source,
    started: started.promise,
    publish(next: ListValue) {
      current = next;
      for (const currentListener of [...listeners]) {
        void currentListener({ kind: "value", value: next });
      }
    },
  };
}

async function renameWithList(
  ctx: Ctx<PiRoamPrincipal>,
  list: ReturnType<typeof controlledList>,
  signal?: AbortSignal,
): Promise<boolean> {
  const wrapped = new Proxy(ctx, {
    get(target, property) {
      if (property === "get") {
        return async (Type: unknown, params: unknown) => {
          if (Type === ThingsList) {
            return { list: list.source };
          }
          return Reflect.apply(target.get, target, [Type, params]);
        };
      }
      if (property === "abortSignal" && signal !== undefined) {
        return signal;
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Ctx<PiRoamPrincipal>;
  return renameSettingsThing(wrapped);
}

async function seededSettings(k: KindServer<typeof CompactionSettingsKind>) {
  return k.host.root(async (ctx) => {
    const one = await ctx.get(OneThing, { kind: CompactionSettingsKind.name });
    return until(
      one.thing,
      (thing) => thing !== "",
      within("the seeded Settings thing", ctx),
    );
  }, context);
}

let k: KindServer<typeof CompactionSettingsKind> | undefined;

beforeEach(async () => {
  k = await kindServer(
    { name: piRoamContextAutocompactPlugin.name, root: ROOT, server },
    CompactionSettingsKind,
    context,
  );
});

afterEach(() => k?.close());

it("reads defaults and configures either field through public ticks at Editor", async () => {
  assert.ok(k);
  const ann = await k.person("Ann");
  const settings = await k.thingIn(k.pi, "Context autocompact");
  await k.role(
    k.pi,
    settings,
    { kind: "person", person: ann.person },
    "editor",
  );
  await k.holding(ann, k.pi, settings, async (ref, ctx) => {
    const read = withTicks(ref, "read");
    const edit = withTicks(ref, "edit");
    assert.ok(read);
    assert.ok(edit);
    assert.equal(read.backgroundKiB.value, 512);
    assert.equal(read.blockingKiB.value, 768);
    assert.deepEqual(read.overrides.value, []);

    await edit.configure({ backgroundKiB: 256 }, ctx);
    assert.equal(read.backgroundKiB.value, 256);
    assert.equal(read.blockingKiB.value, 768);

    await edit.configure({ blockingKiB: 1024 }, ctx);
    assert.equal(read.backgroundKiB.value, 256);
    assert.equal(read.blockingKiB.value, 1024);
    assert.deepEqual(read.overrides.value, []);
  });
});

it("refuses a background target outside the blocking threshold without changing either value", async () => {
  assert.ok(k);
  const ann = await k.person("Ann");
  const settings = await k.thingIn(k.pi, "Context autocompact");
  await k.role(k.pi, settings, { kind: "person", person: ann.person }, "admin");
  await k.holding(ann, k.pi, settings, async (ref, ctx) => {
    await assert.rejects(
      ref.configure!({ backgroundKiB: 768, blockingKiB: 512 }, ctx),
      /background must be smaller than blocking/,
    );
    assert.equal(ref.backgroundKiB!.value, 512);
    assert.equal(ref.blockingKiB!.value, 768);

    await assert.rejects(
      ref.configure!({ backgroundKiB: 768 }, ctx),
      /background must be smaller than blocking/,
    );
    await assert.rejects(
      ref.configure!({ blockingKiB: 512 }, ctx),
      /background must be smaller than blocking/,
    );
    assert.equal(ref.backgroundKiB!.value, 512);
    assert.equal(ref.blockingKiB!.value, 768);
  });
});

it("refuses fractional and out-of-range values without changing either field", async () => {
  assert.ok(k);
  const ann = await k.person("Ann");
  const settings = await k.thingIn(k.pi, "Context autocompact");
  await k.role(k.pi, settings, { kind: "person", person: ann.person }, "admin");
  await k.holding(ann, k.pi, settings, async (ref, ctx) => {
    await Promise.all(
      [
        { backgroundKiB: 0 },
        { backgroundKiB: 1.5 },
        { backgroundKiB: 1_048_577 },
        { blockingKiB: 0 },
        { blockingKiB: 1.5 },
        { blockingKiB: 1_048_577 },
      ].map((change) => assert.rejects(ref.configure!(change, ctx))),
    );
    assert.equal(ref.backgroundKiB!.value, 512);
    assert.equal(ref.blockingKiB!.value, 768);
  });
});

it("keeps both fields when different holders configure them concurrently", async () => {
  assert.ok(k);
  const ann = await k.person("Ann");
  const bob = await k.person("Bob");
  const settings = await k.thingIn(k.pi, "Context autocompact");
  await Promise.all(
    [ann, bob].map((person) =>
      k!.role(
        k!.pi,
        settings,
        { kind: "person", person: person.person },
        "admin",
      ),
    ),
  );
  const holders = await k.holders([ann, bob], k.pi, settings);
  try {
    const [first, second] = holders.held;
    assert.ok(first && second);
    await Promise.all([
      first.ref.configure!({ backgroundKiB: 256 }, first.ctx),
      second.ref.configure!({ blockingKiB: 1024 }, second.ctx),
    ]);
  } finally {
    await holders.release();
  }
  await k.holding(ann, k.pi, settings, async (ref) => {
    assert.equal(ref.backgroundKiB!.value, 256);
    assert.equal(ref.blockingKiB!.value, 1024);
  });
});

it("writes a complete normalized candidate and rejects invalid replacements atomically", async () => {
  assert.ok(k);
  const ann = await k.person("Ann");
  const settings = await k.thingIn(k.pi, "Context autocompact");
  await k.role(k.pi, settings, { kind: "person", person: ann.person }, "admin");
  await k.holding(ann, k.pi, settings, async (ref, ctx) => {
    const next = {
      backgroundKiB: 256,
      blockingKiB: 1024,
      overrides: [
        {
          pattern: "  ^Mistral  ",
          enabled: true,
          backgroundKiB: 128,
          blockingKiB: 512,
        },
      ],
    };
    assert.deepEqual(await ref.configure!(next, ctx), {
      backgroundKiB: 256,
      blockingKiB: 1024,
      overrides: [
        {
          pattern: "^Mistral",
          enabled: true,
          backgroundKiB: 128,
          blockingKiB: 512,
        },
      ],
    });
    assert.deepEqual(ref.overrides!.value, [
      {
        pattern: "^Mistral",
        enabled: true,
        backgroundKiB: 128,
        blockingKiB: 512,
      },
    ]);

    const before = ref.overrides!.value;
    await Promise.all(
      [
        [{ pattern: " ", enabled: true, backgroundKiB: 128, blockingKiB: 512 }],
        [
          {
            pattern: "[[",
            enabled: true,
            backgroundKiB: 128,
            blockingKiB: 512,
          },
        ],
        [
          {
            pattern: " same ",
            enabled: true,
            backgroundKiB: 128,
            blockingKiB: 512,
          },
          {
            pattern: "same",
            enabled: false,
            backgroundKiB: 128,
            blockingKiB: 512,
          },
        ],
        [
          {
            pattern: "valid",
            enabled: true,
            backgroundKiB: 512,
            blockingKiB: 128,
          },
        ],
        [
          {
            pattern: "x".repeat(501),
            enabled: true,
            backgroundKiB: 128,
            blockingKiB: 512,
          },
        ],
      ].map((overrides) => assert.rejects(ref.configure!({ overrides }, ctx))),
    );
    assert.deepEqual(ref.overrides!.value, before);
    assert.equal(ref.backgroundKiB!.value, 256);
    assert.equal(ref.blockingKiB!.value, 1024);
  });
});

it("validates the complete candidate when making a Settings thing", async () => {
  assert.ok(k);
  await assert.rejects(
    k.thingIn(k.pi, "Invalid settings", {
      overrides: [
        { pattern: " ", enabled: true, backgroundKiB: 256, blockingKiB: 512 },
      ],
    }),
  );
  const settings = await k.thingIn(k.pi, "Made settings", {
    backgroundKiB: 256,
    blockingKiB: 1024,
    overrides: [
      {
        pattern: " model ",
        enabled: true,
        backgroundKiB: 128,
        blockingKiB: 512,
      },
    ],
  });
  const ann = await k.person("Ann");
  await k.role(k.pi, settings, { kind: "person", person: ann.person }, "admin");
  await k.holding(ann, k.pi, settings, async (ref) => {
    assert.equal(ref.backgroundKiB!.value, 256);
    assert.equal(ref.blockingKiB!.value, 1024);
    assert.deepEqual(ref.overrides!.value, [
      { pattern: "model", enabled: true, backgroundKiB: 128, blockingKiB: 512 },
    ]);
  });
});

it("accepts a version 1 holder without resetting current values or overrides", async () => {
  assert.ok(k);
  const ann = await k.person("Ann");
  const settings = await k.thingIn(k.pi, "Context autocompact");
  await k.role(k.pi, settings, { kind: "person", person: ann.person }, "admin");
  await k.holding(ann, k.pi, settings, async (ref, ctx) => {
    await ref.configure!(
      {
        backgroundKiB: 256,
        blockingKiB: 1024,
        overrides: [
          {
            pattern: "model",
            enabled: true,
            backgroundKiB: 128,
            blockingKiB: 512,
          },
        ],
      },
      ctx,
    );
  });

  await k.host.root(
    async (ctx) => {
      const old = await ctx.get(CompactionSettingsKindV1.contract, {
        workspace: k!.pi,
        thing: settings,
      });
      const edit = withTicks(old, "edit");
      assert.ok(edit);
      assert.deepEqual(await edit.configure({ blockingKiB: 2048 }, ctx), {
        backgroundKiB: 256,
        blockingKiB: 2048,
      });
    },
    context,
    { principal: ann },
  );

  await k.holding(ann, k.pi, settings, async (ref) => {
    assert.equal(ref.backgroundKiB!.value, 256);
    assert.equal(ref.blockingKiB!.value, 2048);
    assert.deepEqual(ref.overrides!.value, [
      { pattern: "model", enabled: true, backgroundKiB: 128, blockingKiB: 512 },
    ]);
  });
});

it("gives a Viewer all values through public read but no edit access", async () => {
  assert.ok(k);
  const bob = await k.person("Bob");
  const settings = await k.thingIn(k.pi, "Context autocompact");
  await k.role(
    k.pi,
    settings,
    { kind: "person", person: bob.person },
    "viewer",
  );
  await k.holding(bob, k.pi, settings, async (ref) => {
    const read = withTicks(ref, "read");
    assert.ok(read);
    assert.equal(read.backgroundKiB.value, 512);
    assert.equal(read.blockingKiB.value, 768);
    assert.deepEqual(read.overrides.value, []);
    assert.equal(withTicks(ref, "edit"), undefined);
    assert.equal(ref.configure, undefined);
  });
});

it("waits for a delayed Settings row before renaming the original label", async () => {
  assert.ok(k);
  const settings = await seededSettings(k);
  await k.things.rename(
    { thing: settings, name: "Compaction thresholds" },
    context,
  );
  const list = controlledList({ rows: [] });
  await k.host.root(async (ctx) => {
    const pending = renameWithList(ctx, list);
    await list.started;
    const before = await k!.things.thing(settings, context);
    list.publish({
      rows: [{ thing: settings, name: "Compaction thresholds" }],
    });
    assert.equal(before?.name, "Compaction thresholds");
    assert.equal(await pending, true);
  }, context);
  assert.equal(
    (await k.things.thing(settings, context))?.name,
    "Context autocompact",
  );
});

it("rejects a pending Settings rename wait when its context aborts", async () => {
  assert.ok(k);
  const list = controlledList({ rows: [] });
  await k.host.root(async (ctx) => {
    const controller = new AbortController();
    const reason = new Error("cancel the rename wait");
    const pending = renameWithList(ctx, list, controller.signal);
    await list.started;
    const rejection = assert.rejects(pending, (error) => error === reason);
    controller.abort(reason);
    await rejection;
  }, context);
});

it("renames only the original Settings label", async () => {
  assert.ok(k);
  const settings = await seededSettings(k);
  await k.things.rename(
    { thing: settings, name: "Compaction thresholds" },
    context,
  );
  await k.reload();
  await k.host.root(async (ctx) => {
    const list = await ctx.get(ThingsList, {
      workspace: k!.pi,
      kind: CompactionSettingsKind.name,
      from: "here",
    });
    await until(
      list.list,
      (value) =>
        value.rows.length === 1 &&
        value.rows[0]?.thing === settings &&
        value.rows[0]?.name === "Context autocompact",
      within("the renamed Settings thing", ctx),
    );
  }, context);
  assert.equal(
    (await k.things.thing(settings, context))?.name,
    "Context autocompact",
  );

  await k.things.rename({ thing: settings, name: "Custom name" }, context);
  assert.equal(await k.host.root(renameSettingsThing, context), true);
  assert.equal((await k.things.thing(settings, context))?.name, "Custom name");
});
