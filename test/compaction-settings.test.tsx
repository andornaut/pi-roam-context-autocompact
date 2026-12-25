import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import {
  BACKGROUND_CONTEXT as context,
  type KeptFrom,
} from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  type PageStandIns,
  pageStandIns,
  standIn,
  standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { ThingPages } from "@earendil-works/pi-roam/v1/web/kit";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { waitFor } from "@testing-library/dom";
import type { ReactNode } from "react";

import {
  CompactionSettingsForm,
  SETTINGS_READ,
} from "../compaction-settings.tsx";
import { CompactionSettingsKind } from "../contract.ts";
import { piRoamContextAutocompactPlugin } from "../plugin.ts";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const settings = ids.thing("settings", CompactionSettingsKind);
const NO_ROUTE = {
  value: undefined,
  inner: [],
  go: () => {},
  replace: () => {},
};

let page: PageStandIns | undefined;
afterEach(() => page?.close(context));

/** The form with its two stand-in values and the signed-in person's ticks on the Settings thing. */
async function opened(
  node: ReactNode,
  backgroundKiB: ReturnType<typeof standInValue<number>>,
  blockingKiB: ReturnType<typeof standInValue<number>>,
  ticks: readonly string[] = ["read", "edit"],
  validate?: (change: SettingsChange) => unknown,
): Promise<PageStandIns> {
  page = await pageStandIns(
    {
      builtIns: ["things", "transcript", "mentions", "preferences"],
      tree: {
        workspace: pi,
        kind: ids.kind("pi.things.pi"),
        name: "Pi",
        things: [
          {
            thing: settings,
            kind: CompactionSettingsKind.name,
            name: "Context autocompact",
            ticks,
          },
        ],
      },
      serve: [
        standIn(CompactionSettingsKind, ({ self }) => ({
          backgroundKiB: () => backgroundKiB.watch(self),
          blockingKiB: () => blockingKiB.watch(self),
          configure: async (change) => {
            await validate?.(change);
            if (change.backgroundKiB !== undefined) {
              backgroundKiB.set(change.backgroundKiB);
            }
            if (change.blockingKiB !== undefined) {
              blockingKiB.set(change.blockingKiB);
            }
            return {
              backgroundKiB: backgroundKiB.value,
              blockingKiB: blockingKiB.value,
            };
          },
        })),
      ],
    },
    context,
  );
  page.render(node);
  return page;
}

/** The Settings part, held as its host holds it. */
function Settings({
  kept = null,
  readOnly = false,
}: {
  readonly kept?: KeptFrom | null;
  readonly readOnly?: boolean;
}) {
  const hold = useThing(CompactionSettingsKind, pi, settings, SETTINGS_READ);
  return hold.kind === "ready" ? (
    <CompactionSettingsForm
      held={hold.held}
      readOnly={readOnly}
      kept={kept}
      route={NO_ROUTE}
      thing={settings}
      workspace={pi}
    />
  ) : null;
}

const field = (name: "backgroundKiB" | "blockingKiB") =>
  document.querySelector<HTMLInputElement>(`[data-threshold="${name}"]`);

type SettingsChange = {
  readonly backgroundKiB?: number;
  readonly blockingKiB?: number;
};

const configures = (on: PageStandIns) =>
  on.log.calls
    .filter(({ method }) => method === "configure")
    .map(({ args }) => args as SettingsChange);

it("shows the defaults in the thing's Settings face and writes each edited field on blur", async () => {
  const backgroundKiB = standInValue<number>(512);
  const blockingKiB = standInValue<number>(768);
  const on = await opened(<Settings />, backgroundKiB, blockingKiB);
  await waitFor(() => {
    assert.equal(field("backgroundKiB")?.value, "512");
    assert.equal(field("blockingKiB")?.value, "768");
  });

  await on.user.clear(field("backgroundKiB")!);
  await on.user.type(field("backgroundKiB")!, "256");
  await on.user.tab();
  await waitFor(() =>
    assert.deepEqual(configures(on), [{ backgroundKiB: 256 }]),
  );
  assert.equal(backgroundKiB.value, 256);
  assert.equal(blockingKiB.value, 768);

  await on.user.clear(field("blockingKiB")!);
  await on.user.type(field("blockingKiB")!, "1024");
  await on.user.tab();
  await waitFor(() =>
    assert.deepEqual(configures(on), [
      { backgroundKiB: 256 },
      { blockingKiB: 1024 },
    ]),
  );
  assert.equal(backgroundKiB.value, 256);
  assert.equal(blockingKiB.value, 1024);
  assert.deepEqual(on.errors, []);
});

it("groups the ordered fields with an accessible legend and no Save button", async () => {
  const on = await opened(
    <Settings />,
    standInValue<number>(512),
    standInValue<number>(768),
  );
  await waitFor(() => assert.equal(field("backgroundKiB")?.value, "512"));

  const group = on.screen.getByRole("group", {
    name: "Compaction thresholds",
  });
  assert.equal(group.tagName, "FIELDSET");
  const legendId = group.getAttribute("aria-labelledby");
  assert.ok(legendId);
  assert.equal(
    document.getElementById(legendId)?.textContent,
    "Compaction thresholds",
  );
  assert.equal(group.contains(field("backgroundKiB")), true);
  assert.equal(group.contains(field("blockingKiB")), true);
  assert.equal(
    group.textContent?.includes(
      "Start background compaction above this estimated context size.",
    ),
    true,
  );
  assert.equal(
    group.textContent?.includes(
      "Wait for compaction above this estimated context size before the next request.",
    ),
    true,
  );
  assert.equal(on.screen.queryByRole("button", { name: /save/i }), null);
  assert.deepEqual(on.errors, []);
});

it("keeps a refused draft and stored values, then retries a valid value", async () => {
  const backgroundKiB = standInValue<number>(512);
  const blockingKiB = standInValue<number>(768);
  const orderError =
    "Background target must be smaller than the blocking safety threshold.";
  const on = await opened(
    <Settings />,
    backgroundKiB,
    blockingKiB,
    ["read", "edit"],
    (change) => {
      const background = change.backgroundKiB ?? backgroundKiB.value;
      const blocking = change.blockingKiB ?? blockingKiB.value;
      if (background >= blocking) {
        throw new Error(orderError);
      }
    },
  );
  await waitFor(() => assert.equal(field("backgroundKiB")?.value, "512"));

  await on.user.clear(field("backgroundKiB")!);
  await on.user.type(field("backgroundKiB")!, "768");
  await on.user.tab();
  await on.screen.findByText(orderError);
  assert.equal(backgroundKiB.value, 512);
  assert.equal(blockingKiB.value, 768);
  assert.equal(field("backgroundKiB")?.value, "768");
  assert.equal(field("backgroundKiB")?.readOnly, false);

  await on.user.clear(field("backgroundKiB")!);
  await on.user.type(field("backgroundKiB")!, "256");
  await on.user.tab();
  await waitFor(() => assert.equal(backgroundKiB.value, 256));
  await waitFor(() => assert.equal(on.screen.queryByText(orderError), null));
  assert.equal(blockingKiB.value, 768);
  assert.deepEqual(configures(on), [
    { backgroundKiB: 768 },
    { backgroundKiB: 256 },
  ]);
  assert.deepEqual(on.errors, []);
});

it("writes nothing on a focus and blur alone and follows an outside update", async () => {
  const backgroundKiB = standInValue<number>(512);
  const blockingKiB = standInValue<number>(768);
  const on = await opened(<Settings />, backgroundKiB, blockingKiB);
  await waitFor(() => assert.equal(field("backgroundKiB")?.value, "512"));

  await on.user.click(field("backgroundKiB")!);
  await on.user.tab();
  assert.deepEqual(configures(on), []);
  backgroundKiB.set(384);
  await waitFor(() => assert.equal(field("backgroundKiB")?.value, "384"));
  assert.deepEqual(on.errors, []);
});

it("prevents duplicate same-field writes while the other field saves independently", async () => {
  const backgroundKiB = standInValue<number>(512);
  const blockingKiB = standInValue<number>(768);
  const pending = Promise.withResolvers<null>();
  const on = await opened(
    <Settings />,
    backgroundKiB,
    blockingKiB,
    ["read", "edit"],
    async (change) => {
      if (change.backgroundKiB !== undefined) {
        await pending.promise;
      }
    },
  );
  await waitFor(() => assert.equal(field("backgroundKiB")?.value, "512"));

  await on.user.clear(field("backgroundKiB")!);
  await on.user.type(field("backgroundKiB")!, "256");
  await on.user.tab();
  await waitFor(() => assert.equal(field("backgroundKiB")?.readOnly, true));
  assert.equal(field("blockingKiB")?.readOnly, false);

  await on.user.type(field("backgroundKiB")!, "1024");
  await on.user.tab();
  assert.deepEqual(configures(on), [{ backgroundKiB: 256 }]);
  assert.equal(field("backgroundKiB")?.value, "256");

  await on.user.clear(field("blockingKiB")!);
  await on.user.type(field("blockingKiB")!, "1024");
  await on.user.tab();
  await waitFor(() =>
    assert.deepEqual(configures(on), [
      { backgroundKiB: 256 },
      { blockingKiB: 1024 },
    ]),
  );
  assert.equal(backgroundKiB.value, 512);
  assert.equal(blockingKiB.value, 1024);
  assert.equal(field("backgroundKiB")?.readOnly, true);

  pending.resolve(null);
  await waitFor(() => assert.equal(field("backgroundKiB")?.readOnly, false));
  assert.equal(backgroundKiB.value, 256);
  assert.equal(blockingKiB.value, 1024);
  assert.equal(field("backgroundKiB")?.value, "256");
  assert.deepEqual(on.errors, []);
});

it("shows labelled values without inputs when Edit is not granted", async () => {
  const on = await opened(
    <Settings />,
    standInValue<number>(512),
    standInValue<number>(768),
    ["read"],
  );
  await on.screen.findByText("Background compaction target (KiB)");
  await on.screen.findByText("Blocking safety threshold (KiB)");
  await on.screen.findByText("512 KiB");
  await on.screen.findByText("768 KiB");
  assert.equal(field("backgroundKiB"), null);
  assert.equal(field("blockingKiB"), null);
  assert.deepEqual(configures(on), []);
  assert.deepEqual(on.errors, []);
});

it("shows labelled values without inputs when the part is read-only", async () => {
  const on = await opened(
    <Settings readOnly />,
    standInValue<number>(512),
    standInValue<number>(768),
  );
  await on.screen.findByText("Background compaction target (KiB)");
  await on.screen.findByText("Blocking safety threshold (KiB)");
  await on.screen.findByText("512 KiB");
  await on.screen.findByText("768 KiB");
  assert.equal(field("backgroundKiB"), null);
  assert.equal(field("blockingKiB"), null);
  assert.deepEqual(configures(on), []);
  assert.deepEqual(on.errors, []);
});

it("shows labelled values without inputs when a config file keeps the thing", async () => {
  const kept: KeptFrom = {
    keeper: piRoamContextAutocompactPlugin.name,
    layer: "pi",
    file: "pi.json",
  };
  const on = await opened(
    <Settings kept={kept} />,
    standInValue<number>(512),
    standInValue<number>(768),
    ["read", "edit"],
  );
  await on.screen.findByText("Background compaction target (KiB)");
  await on.screen.findByText("Blocking safety threshold (KiB)");
  await on.screen.findByText("512 KiB");
  await on.screen.findByText("768 KiB");
  assert.equal(field("backgroundKiB"), null);
  assert.equal(field("blockingKiB"), null);
  assert.deepEqual(configures(on), []);
  assert.deepEqual(on.errors, []);
});

it("registers the Settings part on the thing page", () => {
  const contributions: [unknown, unknown][] = [];
  const self = {
    contribute: (registry: unknown, value: unknown) => {
      contributions.push([registry, value]);
    },
  } as unknown as Parameters<typeof web.setup>[1];
  web.setup({} as Parameters<typeof web.setup>[0], self);
  const pages = contributions.find(
    ([registry]) => registry === ThingPages,
  )?.[1] as readonly { kind: string; settings?: unknown }[] | undefined;
  assert.equal(pages?.length, 1);
  assert.equal(pages?.[0]?.kind, CompactionSettingsKind.name);
  assert.equal(CompactionSettingsKind.info.seed?.name, "Context autocompact");
  assert.notEqual(pages?.[0]?.settings, undefined);
});

it("does not register a personal Preferences section", () => {
  const contributions: [unknown, unknown][] = [];
  const self = {
    contribute: (registry: unknown, value: unknown) => {
      contributions.push([registry, value]);
    },
  } as unknown as Parameters<typeof web.setup>[1];
  web.setup({} as Parameters<typeof web.setup>[0], self);
  assert.equal(
    contributions.some(([registry]) => registry === PreferenceSections),
    false,
  );
});
