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
      getProviders: () => [
        {
          id: "provider-thing-id",
          getModels: () => [
            {
              provider: "provider-thing-id",
              id: "model",
              name: "Model display",
              contextWindow: LARGE_WINDOW,
            },
          ],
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

function compactionHandler(
  extensions: readonly Extension[],
): Pick<CompactionHooks, "beforeCompact">["beforeCompact"] {
  const compaction = extensions
    .flatMap((extension) => extension.hooks ?? [])
    .find(({ task }) => task === CompactionTask.definition.name);
  assert.ok(compaction, "the worker contributes no compaction hook");
  return (compaction.handlers as Pick<CompactionHooks, "beforeCompact">)
    .beforeCompact;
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
  const overrides = watchable<
    {
      readonly pattern: string;
      readonly enabled: boolean;
      readonly backgroundKiB: number;
      readonly blockingKiB: number;
    }[]
  >([]);
  const held = {
    thing: ids.thing("settings", CompactionSettingsKind),
    ref: {
      granted: new Set(["read"]),
      name: watchable("Context autocompact"),
      backgroundKiB,
      blockingKiB,
      overrides,
    },
    granted: new Set(["read"]),
  } as unknown as HeldThing;
  const objects = {} as SessionObjects;
  const part = settingsPart(contributions);
  let given = part([held], objects);
  let stop = () => {};
  function refresh() {
    stop();
    given = part([held], objects);
    assert.ok(given.again);
    stop = given.again(refresh);
  }
  assert.ok(given.again);
  stop = given.again(refresh);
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
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

  overrides.set([
    {
      pattern: "model display",
      enabled: true,
      backgroundKiB: 128,
      blockingKiB: 512,
    },
  ]);
  assert.equal(
    compaction.modelOverrides?.["provider-thing-id/model"]?.reserveTokens,
    524_288,
  );
  assert.equal(
    compaction.modelOverrides?.["provider-thing-id/model"]?.backgroundTokens,
    393_216,
  );
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  overrides.set([]);
  assert.equal(
    compaction.modelOverrides?.["provider-thing-id/model"]?.reserveTokens,
    262_144,
  );
  stop();
});

it("preserves failed provider reads and clears entries after empty or missing providers", async () => {
  const { compaction, extensions } = setupWorker();
  const beforeRequest = generationHook(extensions);
  const beforeCompact = compactionHandler(extensions);
  const providerId = "provider-thing-id";
  const model = {
    provider: providerId,
    id: "model",
    name: "Model display",
    contextWindow: LARGE_WINDOW,
  };
  let readModels = () => [model];
  let providers = [{ id: providerId, getModels: () => readModels() }];
  const api = {
    models: { getProviders: () => providers },
  } as unknown as HookApi;

  await beforeRequest({ messages: [] }, api, context);
  const learned = compaction.modelOverrides;
  assert.deepEqual(Object.keys(learned ?? {}), ["provider-thing-id/model"]);

  readModels = () => {
    throw new Error("provider unavailable");
  };
  await beforeRequest({ messages: [] }, api, context);
  assert.deepEqual(compaction.modelOverrides, learned);

  providers = [];
  await beforeCompact(undefined as never, api, context);
  assert.deepEqual(compaction.modelOverrides, {});

  readModels = () => [model];
  providers = [{ id: providerId, getModels: () => readModels() }];
  await beforeRequest({ messages: [] }, api, context);
  const relearned = compaction.modelOverrides;
  assert.deepEqual(Object.keys(relearned ?? {}), ["provider-thing-id/model"]);

  readModels = () => {
    throw new Error("provider unavailable again");
  };
  await beforeCompact(undefined as never, api, context);
  assert.deepEqual(compaction.modelOverrides, relearned);

  readModels = () => [];
  await beforeRequest({ messages: [] }, api, context);
  assert.deepEqual(compaction.modelOverrides, {});
});

it("keeps generation and compaction refresh handlers distinct", () => {
  const { extensions } = setupWorker();
  assert.notStrictEqual(
    generationHook(extensions),
    compactionHandler(extensions),
  );
});
