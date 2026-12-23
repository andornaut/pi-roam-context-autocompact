// The threshold form on page stand-ins: defaults, one-field writes on blur, live outside updates, and read-only display.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  type PageStandIns,
  pageStandIns,
  standIn,
  standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import type { ReactNode } from "react";
import {
  CompactionSettingsForm,
  SETTINGS_READ,
} from "../compaction-settings.tsx";
import { CompactionSettingsKind } from "../contract.ts";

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
            name: "Compaction thresholds",
            ticks,
          },
        ],
      },
      serve: [
        standIn(CompactionSettingsKind, ({ self }) => ({
          backgroundKiB: () => backgroundKiB.watch(self),
          blockingKiB: () => blockingKiB.watch(self),
          configure: async (change) => {
            if (change.backgroundKiB !== undefined)
              backgroundKiB.set(change.backgroundKiB);
            if (change.blockingKiB !== undefined)
              blockingKiB.set(change.blockingKiB);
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
function Settings() {
  const hold = useThing(CompactionSettingsKind, pi, settings, SETTINGS_READ);
  return hold.kind === "ready" ? (
    <CompactionSettingsForm
      held={hold.held}
      readOnly={false}
      kept={null}
      route={NO_ROUTE}
      thing={settings}
      workspace={pi}
    />
  ) : null;
}

const field = (name: "backgroundKiB" | "blockingKiB") =>
  document.querySelector<HTMLInputElement>(`[data-threshold="${name}"]`);

const configures = (on: PageStandIns) =>
  on.log.calls
    .filter(({ method }) => method === "configure")
    .map(
      ({ args }) => args as { backgroundKiB?: number; blockingKiB?: number },
    );

it("shows the 512 and 768 KiB defaults and writes each edited field on blur", async () => {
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
