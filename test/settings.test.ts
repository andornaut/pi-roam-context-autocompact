import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  BACKGROUND_CONTEXT as context,
  until,
} from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
  type KindServer,
  kindServer,
  within,
} from "@earendil-works/pi-roam/v1/testing";

import { CompactionSettingsKind } from "../contract.ts";
import { piRoamContextAutocompactPlugin } from "../plugin.ts";
import server, { renameSettingsThing } from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** Waits until `done` holds, for at most ten seconds. */
async function eventually(
  done: () => Promise<boolean>,
  deadline = Date.now() + 10_000,
): Promise<boolean> {
  if (await done()) {
    return true;
  }
  if (Date.now() > deadline) {
    return false;
  }
  await delay(20);
  return eventually(done, deadline);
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

it("defaults to 512 and 768 KiB and configures either field atomically", async () => {
  assert.ok(k);
  const ann = await k.person("Ann");
  const settings = await k.thingIn(k.pi, "Context autocompact");
  await k.role(k.pi, settings, { kind: "person", person: ann.person }, "admin");
  await k.holding(ann, k.pi, settings, async (ref, ctx) => {
    assert.equal(ref.backgroundKiB!.value, 512);
    assert.equal(ref.blockingKiB!.value, 768);

    await ref.configure!({ backgroundKiB: 256 }, ctx);
    assert.equal(ref.backgroundKiB!.value, 256);
    assert.equal(ref.blockingKiB!.value, 768);

    await ref.configure!({ blockingKiB: 1024 }, ctx);
    assert.equal(ref.backgroundKiB!.value, 256);
    assert.equal(ref.blockingKiB!.value, 1024);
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

it("gives a reader the values but no configure method", async () => {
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
    assert.equal(ref.backgroundKiB!.value, 512);
    assert.equal(ref.blockingKiB!.value, 768);
    assert.equal(ref.configure, undefined);
  });
});

it("renames only the original Settings label", async () => {
  assert.ok(k);
  const settings = await k.host.root(async (ctx) => {
    const one = await ctx.get(OneThing, { kind: CompactionSettingsKind.name });
    return until(
      one.thing,
      (thing) => thing !== "",
      within("the seeded Settings thing", ctx),
    );
  }, context);
  await k.things.rename(
    { thing: settings, name: "Compaction thresholds" },
    context,
  );
  await k.reload();
  assert.ok(
    await eventually(
      async () =>
        (await k!.things.thing(settings, context))?.name ===
        "Context autocompact",
    ),
  );

  await k.things.rename({ thing: settings, name: "Custom name" }, context);
  assert.equal(await k.host.root(renameSettingsThing, context), true);
  assert.equal((await k.things.thing(settings, context))?.name, "Custom name");
});
