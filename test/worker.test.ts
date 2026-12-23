import assert from "node:assert/strict";
import { it } from "node:test";

import {
  BACKGROUND_CONTEXT as context,
  type NativeWatchable,
} from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  type CompactionHooks,
  type CompactionSettings,
  CompactionTask,
  type Extension,
  type GenerationHooks,
  GenerationTask,
  type HookApi,
} from "@earendil-works/pi-roam/v1/worker";
import {
  HarnessPlugins,
  HarnessSettings,
  type HeldThing,
  type SessionObjects,
  type ThingHarness,
  ThingHarnessParts,
} from "@earendil-works/pi-roam/v1/worker/harness";

import { CompactionSettingsKind } from "../contract.ts";
import worker from "../worker.ts";

const LARGE_WINDOW = 1_048_576;

type Setup = {
  readonly compaction: CompactionSettings;
  readonly extensions: readonly Extension[];
  readonly contributions: [unknown, unknown][];
};

function setupWorker(): Setup {
  const contributions: [unknown, unknown][] = [];
  const self = {
    contribute: (registry: unknown, value: unknown) => {
      contributions.push([registry, value]);
    },
  } as unknown as Parameters<typeof worker.setup>[1];
  const host = {
    serve: (
      _type: unknown,
      factory: (params: unknown, self: unknown) => unknown,
    ) => {
      factory({}, self);
    },
  } as unknown as Parameters<typeof worker.setup>[0];
  worker.setup(host, self);

  const settings = contributions.find(
    ([registry]) => registry === HarnessSettings,
  )?.[1] as { readonly compaction?: CompactionSettings } | undefined;
  const compaction = settings?.compaction;
  assert.ok(compaction);

  const extensions = contributions.find(
    ([registry]) => registry === HarnessPlugins,
  )?.[1] as readonly Extension[] | undefined;
  assert.ok(extensions);
  return { compaction, extensions, contributions };
}

function apiWithLargeModel(): HookApi {
  return {
    models: {
      getModels: () => [
        {
          provider: "provider-thing-id",
          id: "model",
          contextWindow: LARGE_WINDOW,
        },
      ],
    },
  } as unknown as HookApi;
}

function generationHook(
  extensions: readonly Extension[],
): Pick<GenerationHooks, "beforeRequest">["beforeRequest"] {
  const generation = extensions
    .flatMap((extension) => extension.hooks ?? [])
    .find(({ task }) => task === GenerationTask.definition.name);
  assert.ok(generation, "the worker contributes no generation hook");
  return (generation.handlers as Pick<GenerationHooks, "beforeRequest">)
    .beforeRequest;
}

function settingsPart(
  contributions: [unknown, unknown][],
): NonNullable<ThingHarness["part"]> {
  const parts = contributions.find(
    ([registry]) => registry === ThingHarnessParts,
  )?.[1] as readonly ThingHarness[] | undefined;
  const entry = parts?.find(({ kind }) => kind === CompactionSettingsKind.name);
  assert.ok(entry?.part, "the worker contributes no compaction Settings part");
  return entry.part;
}

/** A small watchable with synchronous listeners, sufficient for `againWhen`'s refresh path. */
function watchable<T>(initial: T): NativeWatchable<T> & { set(next: T): void } {
  let current = initial;
  const listeners = new Set<(call: unknown) => void>();
  return {
    get value() {
      return current;
    },
    set(next: T) {
      current = next;
      for (const listener of [...listeners]) {
        listener({ kind: "value", value: current });
      }
    },
    watch: async (watchContext: { abortSignal?: AbortSignal }) => ({
      value: current,
      start: (listener: (call: unknown) => void) => {
        listeners.add(listener);
        watchContext.abortSignal?.addEventListener(
          "abort",
          () => listeners.delete(listener),
          { once: true },
        );
      },
      closed: new Promise(() => {}),
    }),
  } as unknown as NativeWatchable<T> & { set(next: T): void };
}

it("contributes settings and refreshes live overrides from the generation hook", async () => {
  const { compaction, extensions } = setupWorker();
  assert.deepEqual(compaction.modelOverrides, {});
  const beforeRequest = generationHook(extensions);

  const result = await beforeRequest(
    { messages: [] },
    apiWithLargeModel(),
    context,
  );
  assert.equal(result, undefined);
  assert.equal(
    compaction.modelOverrides?.["provider-thing-id/model"]?.reserveTokens,
    262_144,
  );
  assert.equal(
    compaction.modelOverrides?.["provider-thing-id/model"]?.backgroundTokens,
    262_144,
  );
});

it("refreshes live overrides from the compaction hook", async () => {
  const { compaction, extensions } = setupWorker();
  const compactionHook = extensions
    .flatMap((extension) => extension.hooks ?? [])
    .find(({ task }) => task === CompactionTask.definition.name);
  assert.ok(compactionHook, "the worker contributes no compaction hook");
  const beforeCompact = (
    compactionHook.handlers as Pick<CompactionHooks, "beforeCompact">
  ).beforeCompact;

  const result = await beforeCompact(
    undefined as never,
    apiWithLargeModel(),
    context,
  );
  assert.equal(result, undefined);
  assert.equal(
    compaction.modelOverrides?.["provider-thing-id/model"]?.reserveTokens,
    262_144,
  );
  assert.equal(
    compaction.modelOverrides?.["provider-thing-id/model"]?.backgroundTokens,
    262_144,
  );
});

it("recomputes existing overrides when a Settings value changes", async () => {
  const { compaction, contributions, extensions } = setupWorker();
  await generationHook(extensions)(
    { messages: [] },
    apiWithLargeModel(),
    context,
  );
  assert.equal(
    compaction.modelOverrides?.["provider-thing-id/model"]?.backgroundTokens,
    262_144,
  );

  const backgroundKiB = watchable(512);
  const blockingKiB = watchable(768);
  const held = {
    thing: ids.thing("settings", CompactionSettingsKind),
    ref: {
      granted: new Set(["read"]),
      name: watchable("Compaction thresholds"),
      backgroundKiB,
      blockingKiB,
    },
    granted: new Set(["read"]),
  } as unknown as HeldThing;
  const objects = {} as SessionObjects;
  const part = settingsPart(contributions);
  const given = part([held], objects);
  assert.ok(given.again);
  const stop = given.again(() => part([held], objects));
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

  backgroundKiB.set(256);
  assert.equal(
    compaction.modelOverrides?.["provider-thing-id/model"]?.reserveTokens,
    262_144,
  );
  assert.equal(
    compaction.modelOverrides?.["provider-thing-id/model"]?.backgroundTokens,
    524_288,
  );
  stop();
});
