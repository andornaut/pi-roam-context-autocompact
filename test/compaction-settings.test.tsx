import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import {
  allow,
  BACKGROUND_CONTEXT as context,
  constant,
  deny,
  type KeptFrom,
  ordered,
} from "@earendil-works/pi-roam/v1";
import {
  ListedProvider,
  ModelInfo,
  type ModelsRefreshedAt,
  type ProviderId,
  type ProviderRows,
  SessionModels,
} from "@earendil-works/pi-roam/v1/providers";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  type PageStandIns,
  pageStandIns,
  type StandIn,
  standIn,
  standInRows,
  standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { ThingPart, useThing } from "@earendil-works/pi-roam/v1/web";
import { ThingPages } from "@earendil-works/pi-roam/v1/web/kit";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import type { ReactNode } from "react";

import {
  CompactionSettingsForm,
  SETTINGS_READ,
} from "../compaction-settings.tsx";
import {
  type CompactionOverride,
  type CompactionSettings,
  CompactionSettingsKind,
  DEFAULT_COMPACTION_SETTINGS,
} from "../contract.ts";
// The testing register loads the provider's actual TypeScript remote declaration from node_modules.
import { ModelProviderModels } from "../node_modules/@earendil-works/pi-roam/plugins/providers/own.ts";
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

const ListedOrder = ordered(ListedProvider, {
  key: ["provider"],
  order: ["at"],
});
const ModelOrder = ordered(ModelInfo, {
  key: ["model"],
  order: ["name", "model"],
});

type CatalogState =
  | { readonly kind: "ready"; readonly rows: readonly ProviderRows[] }
  | { readonly kind: "loading" | "unavailable" }
  | { readonly kind: "failed"; readonly error: string };

function modelInfo(
  id: string,
  name: string,
  contextWindow = 1_048_576,
): ModelInfo {
  return {
    model: ids.model(id),
    name,
    reasoning: false,
    contextWindow,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

function providerRow(
  id: string,
  name: string,
  providerName: string,
  models: readonly ModelInfo[],
): ProviderRows {
  return {
    provider: ids.thing(id) as ProviderId,
    name,
    providerName,
    models: [...models],
  };
}

const readyCatalog = (rows: readonly ProviderRows[]): CatalogState => ({
  kind: "ready",
  rows,
});

function catalogStandIns(state: CatalogState): StandIn[] {
  const rows = state.kind === "ready" ? state.rows : [];
  const listed = standInRows(
    "preview-listed",
    ListedOrder,
    rows.map((row, at) => ({ provider: row.provider, name: row.name, at })),
  );
  const modelLists = rows.map((row, index) =>
    standInRows(`preview-models-${index}`, ModelOrder, row.models),
  );
  const session: StandIn = {
    serve: (host) => {
      host.serve(
        SessionModels,
        (_params, _principal, _admitted, self) => ({
          complete: constant(state.kind === "ready"),
          providers: constant(rows.map((row) => row.provider)),
          listed: listed.list(self, "listed").value,
          definition: async () => {
            throw new Error("Not used by the preview");
          },
          list: async () => [...rows],
          typed: async () => [],
        }),
        {
          admit: () =>
            constant(
              state.kind === "unavailable"
                ? deny("preview catalog unavailable")
                : allow({}),
            ),
        },
      );
    },
  };
  const providers: StandIn = {
    serve: (host) => {
      host.serve(
        ModelProviderModels,
        ({ provider }, _principal, _admitted, self) => {
          const index = rows.findIndex((row) => row.provider === provider);
          const row = rows[index];
          const models = modelLists[index];
          if (row === undefined || models === undefined) {
            throw new Error("Unknown preview provider");
          }
          return {
            providerName: constant(row.providerName),
            refreshedAt: constant<ModelsRefreshedAt>({ kind: "none" }),
            defined: constant(""),
            models: models.list(self, "models").value,
          };
        },
        { admit: () => constant(allow({})) },
      );
    },
  };
  return [listed, ...modelLists, session, providers];
}

type SettingsValue = ReturnType<typeof standInValue<CompactionSettings>>;
type ConfigureOverride = (
  next: CompactionSettings,
  value: SettingsValue,
) => Promise<CompactionSettings>;

let page: PageStandIns | undefined;
let stored: SettingsValue | undefined;
afterEach(async () => {
  await page?.close(context);
  // eslint-disable-next-line require-atomic-updates -- tests are sequential; cleanup owns this page
  page = undefined;
  stored = undefined;
});

function override(pattern: string, enabled = true): CompactionOverride {
  return {
    pattern,
    enabled,
    backgroundKiB: 256,
    blockingKiB: 1024,
  };
}

function withOverrides(
  overrides: readonly CompactionOverride[],
): CompactionSettings {
  return { ...DEFAULT_COMPACTION_SETTINGS, overrides: [...overrides] };
}

/** Open the form with one live stand-in value and derived background, blocking and overrides members. */
async function opened(
  node: ReactNode = <EmbeddedSettings />,
  ticks: readonly string[] = ["read", "edit"],
  initial: CompactionSettings = DEFAULT_COMPACTION_SETTINGS,
  overrideConfigure?: ConfigureOverride,
  catalog: CatalogState = { kind: "ready", rows: [] },
): Promise<PageStandIns> {
  const value = standInValue<CompactionSettings>(initial);
  stored = value;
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
        standIn(CompactionSettingsKind, ({ self }) => {
          const source = value.watch(self);
          return {
            backgroundKiB: () =>
              self.derive([source], ([now]) => now.backgroundKiB),
            blockingKiB: () =>
              self.derive([source], ([now]) => now.blockingKiB),
            overrides: () => self.derive([source], ([now]) => now.overrides),
            configure: async (change) => {
              const next = change as CompactionSettings;
              if (overrideConfigure !== undefined) {
                return overrideConfigure(next, value);
              }
              value.set(next);
              return next;
            },
          };
        }),
        ...catalogStandIns(catalog),
      ],
      facets: [{ name: piRoamContextAutocompactPlugin.name, facet: web }],
    },
    context,
  );
  if (catalog.kind === "failed") {
    page.behavior.failHolds(SessionModels, catalog.error);
  }
  page.render(node);
  return page;
}

/** The direct Settings part for kept-file props that public ThingPart derives from its row. */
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

/** The registered Settings part through the public embedding API. */
function EmbeddedSettings({
  readOnly = false,
}: {
  readonly readOnly?: boolean;
}) {
  return (
    <ThingPart
      part="Settings"
      readOnly={readOnly}
      thing={settings}
      workspace={pi}
    />
  );
}

const field = (name: "backgroundKiB" | "blockingKiB") =>
  document.querySelector<HTMLInputElement>(`[data-threshold="${name}"]`);
const pattern = (index: number) =>
  document.querySelector<HTMLInputElement>(
    `[data-override-pattern='${index}']`,
  );
const overrideBackground = (index: number) =>
  document.querySelector<HTMLInputElement>(
    `[data-override-background='${index}']`,
  );
const overrideBlocking = (index: number) =>
  document.querySelector<HTMLInputElement>(
    `[data-override-blocking='${index}']`,
  );
const addPattern = () =>
  document.querySelector<HTMLInputElement>("[data-add-override-pattern]");
const addBackground = () =>
  document.querySelector<HTMLInputElement>("[data-add-override-background]");
const addBlocking = () =>
  document.querySelector<HTMLInputElement>("[data-add-override-blocking]");
const addButton = () =>
  document.querySelector<HTMLButtonElement>("[data-add-override]")!;
const removeButton = (index: number) =>
  document.querySelector<HTMLButtonElement>(
    `[data-remove-override='${index}']`,
  )!;
const overrideSwitch = (index: number) =>
  document.querySelector<HTMLElement>(`[data-override-enabled='${index}']`)!;
const rows = () => [
  ...document.querySelectorAll<HTMLElement>("[data-override-index]"),
];
const preview = (index: number) =>
  document.querySelector<HTMLElement>(
    `[data-override-match-preview='${index}']`,
  )!;
const previewSummary = (index: number) =>
  preview(index).querySelector<HTMLElement>("[data-match-summary]");
const previewItems = (index: number) => [
  ...preview(index).querySelectorAll<HTMLElement>("[data-match-model]"),
];
const showAllButton = (index: number) =>
  preview(index).querySelector<HTMLButtonElement>("[data-show-all-matches]")!;
const expandPreview = async (on: PageStandIns, index: number) => {
  const details = preview(index).querySelector<HTMLDetailsElement>("details")!;
  if (!details.open) {
    await on.user.click(previewSummary(index)!);
  }
};
const writes = (on: PageStandIns) =>
  on.log.calls.filter(({ method }) => method === "configure");
const configures = (on: PageStandIns) =>
  writes(on).map(({ args }) => args as CompactionSettings);
const saved = (on: PageStandIns): CompactionSettings =>
  configures(on).at(-1) ?? DEFAULT_COMPACTION_SETTINGS;
const switchDisabled = (control: HTMLElement) =>
  control.hasAttribute("data-disabled") || control.hasAttribute("disabled");

const assertNoSaveCancel = (on: PageStandIns) => {
  assert.equal(on.screen.queryByRole("button", { name: /save|cancel/i }), null);
  assert.equal(document.querySelector("select"), null);
};

const assertLocked = () => {
  assert.equal(field("backgroundKiB")?.readOnly, true);
  assert.equal(field("blockingKiB")?.readOnly, true);
  assert.equal(addPattern()?.readOnly, true);
  assert.equal(addButton().disabled, true);
  for (const row of rows()) {
    assert.equal(row.querySelector("input")?.readOnly, true);
    const control = row.querySelector<HTMLElement>("[data-override-enabled]");
    assert.ok(control);
    assert.equal(switchDisabled(control), true);
    assert.equal(
      row.querySelector<HTMLButtonElement>("[data-remove-override]")?.disabled,
      true,
    );
    const matchPreview = row.querySelector<HTMLElement>(
      "[data-override-match-preview]",
    );
    assert.ok(matchPreview);
    assert.equal(matchPreview.hasAttribute("inert"), true);
    const showAll = row.querySelector<HTMLButtonElement>(
      "[data-show-all-matches]",
    );
    if (showAll !== null) {
      assert.equal(showAll.disabled, true);
    }
  }
};

const completed = async (on: PageStandIns, count: number) => {
  await waitFor(() => assert.equal(writes(on).length, count));
  await waitFor(() => assert.equal(field("backgroundKiB")?.readOnly, false));
};

it("shows defaults and writes one complete candidate on each text blur", async () => {
  const on = await opened();
  await waitFor(() => {
    assert.equal(field("backgroundKiB")?.value, "512");
    assert.equal(field("blockingKiB")?.value, "768");
  });
  assert.deepEqual(rows(), []);

  await on.user.clear(field("backgroundKiB")!);
  await on.user.type(field("backgroundKiB")!, "256");
  await on.user.tab();
  await completed(on, 1);
  assert.deepEqual(configures(on), [
    { backgroundKiB: 256, blockingKiB: 768, overrides: [] },
  ]);

  await on.user.clear(field("blockingKiB")!);
  await on.user.type(field("blockingKiB")!, "1024");
  await on.user.tab();
  await completed(on, 2);
  assert.deepEqual(configures(on)[1], {
    backgroundKiB: 256,
    blockingKiB: 1024,
    overrides: [],
  });
  assert.deepEqual(on.errors, []);
});

it("groups default and override field sets with the confirmed headings, icons and separators", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("first"), override("second", false)]),
  );
  await waitFor(() => assert.equal(rows().length, 2));

  const list = on.screen.getByRole("group", { name: "Compaction thresholds" });
  assert.equal(
    list,
    document.querySelector("[data-compaction-thresholds-section]"),
  );
  assert.equal(list.tagName, "FIELDSET");
  const listLegend = list.getAttribute("aria-labelledby");
  assert.ok(listLegend);
  assert.equal(
    document.getElementById(listLegend)?.textContent,
    "Compaction thresholds",
  );
  assert.equal(
    document.querySelector("[data-compaction-title]")?.tagName,
    "H3",
  );
  assert.equal(
    document
      .querySelector("[data-compaction-title-icon]")
      ?.getAttribute("aria-hidden"),
    "true",
  );

  const defaultGroup = on.screen.getByRole("group", {
    name: "Default thresholds",
  });
  assert.equal(defaultGroup.tagName, "FIELDSET");
  assert.equal(
    defaultGroup.querySelector("[data-default-thresholds-title]")?.tagName,
    "H4",
  );
  assert.equal(defaultGroup.querySelector("hr, [role='separator']"), null);
  assert.equal(defaultGroup.contains(field("backgroundKiB")), true);
  assert.equal(defaultGroup.contains(field("blockingKiB")), true);
  assert.equal(
    defaultGroup.querySelector("[data-override-match-preview]"),
    null,
  );

  for (const [index, row] of rows().entries()) {
    const name = `Model override ${index + 1}`;
    assert.equal(row.tagName, "FIELDSET");
    assert.equal(on.screen.getByRole("group", { name }), row);
    assert.equal(row.querySelector("[data-override-title]")?.tagName, "H4");
    assert.equal(row.querySelector("hr, [role='separator']"), null);
    assert.equal(
      within(row).getByRole("button", {
        name: `Remove model override ${index + 1}`,
      }),
      removeButton(index),
    );
    assert.equal(pattern(index)?.value, index === 0 ? "first" : "second");
    assert.equal(overrideBackground(index)?.value, "256");
    assert.equal(overrideBlocking(index)?.value, "1024");
    assert.ok(overrideSwitch(index));
    const remove = removeButton(index);
    const enableRow = row.querySelector<HTMLElement>(
      "[data-override-enable-row]",
    );
    assert.ok(enableRow);
    assert.equal(enableRow.contains(overrideSwitch(index)), true);
    assert.equal(enableRow.contains(remove), false);
    const label = within(enableRow).getByText("Enabled");
    assert.equal(label.tagName, "LABEL");
    assert.equal(
      overrideSwitch(index).getAttribute("aria-labelledby"),
      label.id,
    );
    assert.equal(
      row.querySelector("[data-override-header]")?.contains(remove),
      false,
    );
    assert.equal(
      overrideBlocking(index)!.compareDocumentPosition(enableRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const matchPreview = row.querySelector<HTMLElement>(
      "[data-override-match-preview]",
    );
    assert.ok(matchPreview);
    for (const textField of [
      pattern(index),
      overrideBackground(index),
      overrideBlocking(index),
    ]) {
      assert.ok(textField);
      assert.equal(
        textField.compareDocumentPosition(matchPreview) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }
    assert.equal(
      matchPreview.compareDocumentPosition(enableRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    assert.equal(
      matchPreview.compareDocumentPosition(remove) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const help = within(row).getByText(
      "Disabled entries stay in the list but are not applied.",
    );
    assert.ok(help.id);
    assert.equal(
      overrideSwitch(index)
        .getAttribute("aria-describedby")
        ?.split(" ")
        .includes(help.id),
      true,
    );
    assert.equal(enableRow.contains(help), false);
    assert.equal(
      enableRow.compareDocumentPosition(help) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const enableField = enableRow.parentElement;
    const removeBlock = row.querySelector("[data-override-remove]");
    assert.ok(enableField);
    assert.ok(removeBlock);
    assert.equal(removeBlock.contains(remove), true);
    assert.equal(enableField.nextElementSibling, removeBlock);
    assert.equal(enableField.parentElement, removeBlock.parentElement);
  }
  const separators = [
    ...document.querySelectorAll<HTMLElement>("[data-override-separator]"),
  ];
  assert.equal(separators.length, 2);
  assert.equal(separators[0]?.nextElementSibling, rows()[0]);
  assert.equal(separators[1]?.nextElementSibling, rows()[1]);

  const add = on.screen.getByRole("group", { name: "Add model overrides" });
  assert.equal(add.tagName, "FIELDSET");
  assert.equal(add.querySelector("[data-override-match-preview]"), null);
  assert.equal(add.querySelector("[data-add-override-title]")?.tagName, "H3");
  assert.equal(
    add
      .querySelector("[data-add-override-title-icon]")
      ?.getAttribute("aria-hidden"),
    "true",
  );
  assert.ok(within(add).getByText(/Append an enabled override/));
  assert.ok(within(add).getByRole("button", { name: "Add model override" }));
  const addSeparator = document.querySelector("[data-add-override-separator]");
  assert.equal(addSeparator?.previousElementSibling, list);
  assert.equal(addSeparator?.nextElementSibling, add);
  assertNoSaveCancel(on);
  assert.deepEqual(on.errors, []);
});

it("validates Add drafts, trims and appends only after a successful complete write", async () => {
  const on = await opened();
  await waitFor(() => assert.equal(field("backgroundKiB")?.value, "512"));
  await on.user.click(addButton());
  await on.screen.findByText("Model regex cannot be blank.");
  assert.equal(writes(on).length, 0);
  assert.equal(rows().length, 0);

  await on.user.type(addPattern()!, "[[");
  await on.user.click(addButton());
  await on.screen.findByText("Enter a valid JavaScript regular expression.");
  assert.equal(writes(on).length, 0);
  assert.equal(addPattern()?.value, "[");

  await on.user.clear(addPattern()!);
  fireEvent.input(addPattern()!, { target: { value: "x".repeat(501) } });
  await on.user.click(addButton());
  await on.screen.findByText("Model regex must be 500 characters or fewer.");
  assert.equal(writes(on).length, 0);

  await on.user.clear(addPattern()!);
  await on.user.type(addPattern()!, "  ^Mistral  ");
  await on.user.clear(addBackground()!);
  await on.user.type(addBackground()!, "128");
  await on.user.clear(addBlocking()!);
  await on.user.type(addBlocking()!, "512");
  await on.user.click(addButton());
  await completed(on, 1);
  assert.deepEqual(saved(on), {
    backgroundKiB: 512,
    blockingKiB: 768,
    overrides: [
      {
        pattern: "^Mistral",
        enabled: true,
        backgroundKiB: 128,
        blockingKiB: 512,
      },
    ],
  });
  await waitFor(() => assert.equal(rows().length, 1));
  assert.equal(addPattern()?.value, "");

  await on.user.type(addPattern()!, "^Mistral");
  await on.user.click(addButton());
  await on.screen.findByText(
    "That normalized model regex is already in the list.",
  );
  assert.equal(writes(on).length, 1);
  assert.equal(rows().length, 1);
  assert.equal(addPattern()?.value, "^Mistral");
  assert.deepEqual(on.errors, []);
});

it("keeps invalid text drafts for retry and writes the corrected complete value", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("opus")]),
  );
  const invalidMessage = "Enter a valid JavaScript regular expression.";
  await waitFor(() => assert.equal(pattern(0)?.value, "opus"));
  await on.user.clear(pattern(0)!);
  await on.user.type(pattern(0)!, "[[");
  await on.user.tab();
  await within(preview(0)).findByText(invalidMessage);
  assert.equal(
    (await on.screen.findByRole("alert")).textContent,
    invalidMessage,
  );
  assert.equal(writes(on).length, 0);
  assert.equal(pattern(0)?.value, "[");

  await on.user.clear(pattern(0)!);
  await on.user.type(pattern(0)!, "  opus|sonnet  ");
  await on.user.tab();
  await completed(on, 1);
  assert.deepEqual(saved(on), withOverrides([override("opus|sonnet")]));
  assert.equal(pattern(0)?.value, "opus|sonnet");

  await on.user.clear(field("backgroundKiB")!);
  await on.user.type(field("backgroundKiB")!, "768");
  await on.user.tab();
  await on.screen.findByText(
    "Background target must be smaller than the blocking safety threshold.",
  );
  assert.equal(writes(on).length, 1);
  assert.equal(field("backgroundKiB")?.value, "768");
  await on.user.clear(field("backgroundKiB")!);
  await on.user.type(field("backgroundKiB")!, "256");
  await on.user.tab();
  await completed(on, 2);
  assert.equal(saved(on).backgroundKiB, 256);
  assert.deepEqual(on.errors, []);
});

it("commits switches immediately and includes unblurred edits in Add and Remove writes", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("opus")]),
  );
  await waitFor(() => assert.equal(pattern(0)?.value, "opus"));
  await on.user.clear(field("backgroundKiB")!);
  await on.user.type(field("backgroundKiB")!, "384");
  await on.user.click(overrideSwitch(0));
  await completed(on, 1);
  assert.deepEqual(saved(on), {
    backgroundKiB: 384,
    blockingKiB: 768,
    overrides: [{ ...override("opus"), enabled: false }],
  });

  await on.user.type(addPattern()!, "new");
  await on.user.clear(addBackground()!);
  await on.user.type(addBackground()!, "384");
  await on.user.clear(addBlocking()!);
  await on.user.type(addBlocking()!, "1024");
  await on.user.clear(field("blockingKiB")!);
  await on.user.type(field("blockingKiB")!, "1024");
  await on.user.click(addButton());
  await completed(on, 2);
  assert.deepEqual(saved(on), {
    backgroundKiB: 384,
    blockingKiB: 1024,
    overrides: [
      { ...override("opus"), enabled: false },
      { pattern: "new", enabled: true, backgroundKiB: 384, blockingKiB: 1024 },
    ],
  });

  await on.user.clear(field("backgroundKiB")!);
  await on.user.type(field("backgroundKiB")!, "256");
  await on.user.click(removeButton(0));
  await completed(on, 3);
  assert.deepEqual(saved(on), {
    backgroundKiB: 256,
    blockingKiB: 1024,
    overrides: [
      { pattern: "new", enabled: true, backgroundKiB: 384, blockingKiB: 1024 },
    ],
  });
  assert.equal(rows().length, 1);
  assert.deepEqual(on.errors, []);
});

it("keeps a failed text draft for retry", async () => {
  let fail = true;
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    DEFAULT_COMPACTION_SETTINGS,
    async (next, value) => {
      if (fail) {
        fail = false;
        throw new Error("refused");
      }
      value.set(next);
      return next;
    },
  );
  await waitFor(() => assert.equal(field("backgroundKiB")?.value, "512"));
  await on.user.clear(field("backgroundKiB")!);
  await on.user.type(field("backgroundKiB")!, "256");
  await on.user.tab();
  await on.screen.findByText("refused");
  await waitFor(() => assert.equal(field("backgroundKiB")?.readOnly, false));
  assert.equal(field("backgroundKiB")?.value, "256");
  assert.equal(stored!.value.backgroundKiB, 512);
  assert.equal(writes(on).length, 1);

  await on.user.click(field("backgroundKiB")!);
  await on.user.tab();
  await completed(on, 2);
  assert.equal(saved(on).backgroundKiB, 256);
  assert.equal(stored!.value.backgroundKiB, 256);
  assert.deepEqual(on.errors, []);
});

it("keeps a failed switch draft in the complete candidate for retry", async () => {
  let fail = true;
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("opus")]),
    async (next, value) => {
      if (fail) {
        fail = false;
        throw new Error("refused");
      }
      value.set(next);
      return next;
    },
  );
  await waitFor(() => assert.equal(rows().length, 1));
  assert.equal(overrideSwitch(0).getAttribute("aria-checked"), "true");
  await on.user.click(overrideSwitch(0));
  await on.screen.findByText("refused");
  await waitFor(() => assert.equal(switchDisabled(overrideSwitch(0)), false));
  assert.equal(overrideSwitch(0).getAttribute("aria-checked"), "false");
  assert.equal(stored!.value.overrides[0]?.enabled, true);
  assert.equal(writes(on).length, 1);

  await on.user.click(field("backgroundKiB")!);
  await on.user.tab();
  await completed(on, 2);
  assert.equal(saved(on).overrides[0]?.enabled, false);
  assert.equal(stored!.value.overrides[0]?.enabled, false);
  assert.deepEqual(on.errors, []);
});

it("locks every control during pending writes and does not optimistically Remove", async () => {
  const gate = Promise.withResolvers<null>();
  let first = true;
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("opus")]),
    async (next, value) => {
      if (first) {
        first = false;
        await gate.promise;
        throw new Error("refused");
      }
      value.set(next);
      return next;
    },
  );
  await waitFor(() => assert.equal(rows().length, 1));
  await on.user.click(removeButton(0));
  await waitFor(() => assert.equal(writes(on).length, 1));
  await waitFor(() => assert.equal(removeButton(0).disabled, true));
  assertLocked();
  assert.equal(rows().length, 1);

  gate.resolve(null);
  await on.screen.findByText("refused");
  await waitFor(() => assert.equal(removeButton(0).disabled, false));
  assert.equal(rows().length, 1);
  await on.user.click(removeButton(0));
  await completed(on, 2);
  await waitFor(() => assert.equal(rows().length, 0));
  assert.deepEqual(on.errors, []);
});

it("does not optimistically Add or reset its draft on failure, then retries", async () => {
  const gate = Promise.withResolvers<null>();
  let first = true;
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    DEFAULT_COMPACTION_SETTINGS,
    async (next, value) => {
      if (first) {
        first = false;
        await gate.promise;
        throw new Error("refused");
      }
      value.set(next);
      return next;
    },
  );
  await waitFor(() => assert.ok(addPattern()));
  await on.user.type(addPattern()!, "opus");
  await on.user.click(addButton());
  await waitFor(() => assert.equal(writes(on).length, 1));
  await waitFor(() => assert.equal(addPattern()?.readOnly, true));
  assert.equal(rows().length, 0);
  assertLocked();

  gate.resolve(null);
  await on.screen.findByText("refused");
  await waitFor(() => assert.equal(addPattern()?.readOnly, false));
  assert.equal(rows().length, 0);
  assert.equal(addPattern()?.value, "opus");
  await on.user.click(addButton());
  await completed(on, 2);
  await waitFor(() => assert.equal(rows().length, 1));
  assert.equal(addPattern()?.value, "");
  assert.deepEqual(on.errors, []);
});

it("follows outside updates when clean and isolates a dirty complete draft", async () => {
  const on = await opened();
  await waitFor(() => assert.equal(field("backgroundKiB")?.value, "512"));
  stored!.set(withOverrides([override("outside")]));
  await waitFor(() => assert.equal(pattern(0)?.value, "outside"));
  assert.equal(writes(on).length, 0);

  await on.user.clear(field("backgroundKiB")!);
  await on.user.type(field("backgroundKiB")!, "384");
  stored!.set({
    backgroundKiB: 128,
    blockingKiB: 2048,
    overrides: [override("other")],
  });
  await on.user.tab();
  await completed(on, 1);
  assert.deepEqual(saved(on), {
    backgroundKiB: 384,
    blockingKiB: 768,
    overrides: [override("outside")],
  });
  assert.deepEqual(on.errors, []);
});

it("uses current row state immediately for same-length outside replacements", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("opus")]),
    undefined,
    readyCatalog([
      providerRow("provider-one", "Personal One", "Provider One", [
        modelInfo("opus", "Opus One"),
        modelInfo("mistral", "Mistral Five"),
      ]),
    ]),
  );
  await waitFor(() =>
    assert.equal(previewSummary(0)?.textContent, "1 match, 1 applied"),
  );

  stored!.set(withOverrides([{ ...override("mistral"), enabled: false }]));
  await waitFor(() => assert.equal(pattern(0)?.value, "mistral"));
  assert.equal(preview(0).dataset.matchState, "disabled");
  assert.equal(previewSummary(0)?.textContent, "Disabled, would match 1 model");
  assert.equal(writes(on).length, 0);
  assert.deepEqual(on.errors, []);
});

it("enforces the 100-entry limit in logic as well as the Add button state", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides(
      Array.from({ length: 100 }, (_, index) => override(`^model-${index}$`)),
    ),
  );
  await waitFor(() => assert.equal(rows().length, 100));
  await on.user.type(addPattern()!, "new");
  assert.equal(addButton().disabled, true);
  fireEvent.submit(document.querySelector("[data-add-override-form]")!);
  await on.screen.findByText(
    "The model override list cannot exceed 100 entries.",
  );
  assert.equal(writes(on).length, 0);
  assert.equal(rows().length, 100);
});

it("is inert and writes nothing when Edit is not granted", async () => {
  const on = await opened(<EmbeddedSettings />, ["read"]);
  await on.screen.findByText(
    "Read-only here. Edit at the Pi-root Settings thing.",
  );
  assert.equal(
    document.querySelector("[data-compaction-settings]")?.hasAttribute("inert"),
    true,
  );
  assertLocked();
  assertNoSaveCancel(on);
  assert.equal(writes(on).length, 0);
});

it("is inert for a read-only embedding", async () => {
  const on = await opened(<EmbeddedSettings readOnly />);
  await on.screen.findByText(
    "Read-only here. Edit at the Pi-root Settings thing.",
  );
  assert.equal(
    document.querySelector("[data-compaction-settings]")?.hasAttribute("inert"),
    true,
  );
  assertLocked();
  assert.equal(writes(on).length, 0);
});

it("is inert for a config-kept Settings row even with Edit granted", async () => {
  const kept: KeptFrom = {
    keeper: piRoamContextAutocompactPlugin.name,
    layer: "pi",
    file: "pi.json",
  };
  const on = await opened(<Settings kept={kept} />);
  await on.screen.findByText(/These thresholds come from configuration/);
  assert.equal(on.screen.queryByText(/Edit at the Pi-root/), null);
  assert.equal(
    document.querySelector("[data-compaction-settings]")?.hasAttribute("inert"),
    true,
  );
  assertLocked();
  assert.equal(writes(on).length, 0);
});

it("previews raw and applied matches with model, provider and shadowing details", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([
      override("^mistral-5$"),
      override("^friendly name$"),
      override("mistral|friendly"),
    ]),
    undefined,
    readyCatalog([
      providerRow("provider-one", "Personal One", "Provider One", [
        modelInfo("Mistral-5", "Large model"),
        modelInfo("other", "Friendly Name"),
        modelInfo("tiny", "Mistral tiny", 1024),
      ]),
    ]),
  );
  await waitFor(() => {
    assert.equal(previewSummary(0)?.textContent, "1 match, 1 applied");
    assert.equal(previewSummary(1)?.textContent, "1 match, 1 applied");
    assert.equal(previewSummary(2)?.textContent, "2 matches, 0 applied");
  });
  on.screen.getByText(
    "Match previews use the unfiltered catalog of models offered to new sessions.",
  );

  await expandPreview(on, 0);
  assert.equal(previewItems(0).length, 1);
  const list = preview(0).querySelector("ul");
  assert.ok(list);
  assert.ok(list.id);
  assert.equal(previewSummary(0)?.getAttribute("aria-controls"), list.id);
  assert.match(previewItems(0)[0]?.textContent ?? "", /Large model/);
  assert.match(previewItems(0)[0]?.textContent ?? "", /Mistral-5/);
  assert.match(previewItems(0)[0]?.textContent ?? "", /Provider One/);
  assert.match(previewItems(0)[0]?.textContent ?? "", /Account: Personal One/);
  assert.match(previewItems(0)[0]?.textContent ?? "", /Applied/);

  await expandPreview(on, 1);
  assert.match(previewItems(1)[0]?.textContent ?? "", /Friendly Name/);
  assert.match(previewItems(1)[0]?.textContent ?? "", /other/);

  await expandPreview(on, 2);
  assert.deepEqual(
    previewItems(2)
      .map((item) => item.getAttribute("data-match-model"))
      .sort(),
    ["Mistral-5", "other"],
  );
  const byId = previewItems(2).find(
    (item) => item.getAttribute("data-match-model") === "Mistral-5",
  );
  const byName = previewItems(2).find(
    (item) => item.getAttribute("data-match-model") === "other",
  );
  assert.match(byId?.textContent ?? "", /Shadowed by model override 1/);
  assert.match(byName?.textContent ?? "", /Shadowed by model override 2/);
  assert.doesNotMatch(preview(2).textContent ?? "", /Mistral tiny/);
  assert.equal(writes(on).length, 0);
  assert.deepEqual(on.errors, []);
});

it("shows would-match models and zero applied for a disabled override", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("mistral", false)]),
    undefined,
    readyCatalog([
      providerRow("provider-one", "Personal One", "Provider One", [
        modelInfo("Mistral-5", "Large model"),
      ]),
    ]),
  );
  await waitFor(() =>
    assert.equal(
      previewSummary(0)?.textContent,
      "Disabled, would match 1 model",
    ),
  );
  assert.equal(preview(0).dataset.matchState, "disabled");
  await expandPreview(on, 0);
  assert.equal(
    previewItems(0)[0]?.getAttribute("data-match-model-status"),
    null,
  );
  assert.equal(overrideSwitch(0).getAttribute("aria-checked"), "false");
  assert.equal(writes(on).length, 0);
  assert.deepEqual(on.errors, []);
});

it("debounces live draft previews without writes and refreshes on blur before the existing commit", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("opus")]),
    undefined,
    readyCatalog([
      providerRow("provider-one", "Personal One", "Provider One", [
        modelInfo("opus", "Opus One"),
        modelInfo("mistral", "Mistral Five"),
        modelInfo("other", "Friendly Name"),
      ]),
    ]),
  );
  await waitFor(() =>
    assert.equal(previewSummary(0)?.textContent, "1 match, 1 applied"),
  );

  fireEvent.input(pattern(0)!, { target: { value: "mistral|friendly" } });
  assert.equal(preview(0).dataset.matchState, "updating");
  await waitFor(() =>
    assert.equal(previewSummary(0)?.textContent, "2 matches, 2 applied"),
  );
  assert.equal(writes(on).length, 0);

  fireEvent.input(pattern(0)!, { target: { value: "friendly" } });
  assert.equal(preview(0).dataset.matchState, "updating");
  assert.equal(writes(on).length, 0);
  fireEvent.focusOut(pattern(0)!);
  await waitFor(() =>
    assert.equal(previewSummary(0)?.textContent, "1 match, 1 applied"),
  );
  await completed(on, 1);
  assert.equal(saved(on).overrides[0]?.pattern, "friendly");
  assert.deepEqual(on.errors, []);
});

it("shows blank and invalid pattern drafts without writing", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("first"), override("second")]),
  );
  await waitFor(() => {
    assert.equal(rows().length, 2);
    assert.equal(pattern(0)?.value, "first");
    assert.equal(pattern(1)?.value, "second");
  });
  fireEvent.input(pattern(0)!, { target: { value: "   " } });
  fireEvent.input(pattern(1)!, { target: { value: "[[" } });
  await waitFor(() => {
    assert.equal(preview(0).dataset.matchState, "blank");
    assert.equal(preview(1).dataset.matchState, "invalid-pattern");
  });
  on.screen.getByText("Enter a model regex to preview matches.");
  on.screen.getByText("Enter a valid JavaScript regular expression.");
  assert.equal(writes(on).length, 0);
  assert.deepEqual(on.errors, []);
});

it("shows zero counts and an empty match panel", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("missing")]),
    undefined,
    readyCatalog([
      providerRow("provider-one", "Personal One", "Provider One", [
        modelInfo("model", "Model"),
      ]),
    ]),
  );
  await waitFor(() =>
    assert.equal(previewSummary(0)?.textContent, "0 matches, 0 applied"),
  );
  await expandPreview(on, 0);
  on.screen.getByText("No models offered to new sessions match this pattern.");
  assert.equal(writes(on).length, 0);
  assert.deepEqual(on.errors, []);
});

it("distinguishes an empty catalog from a pattern with no matches", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("missing")]),
  );
  await waitFor(() =>
    assert.equal(previewSummary(0)?.textContent, "0 matches, 0 applied"),
  );
  await expandPreview(on, 0);
  on.screen.getByText("No models are offered to new sessions.");
  assert.equal(writes(on).length, 0);
  assert.deepEqual(on.errors, []);
});

it("shows a loading catalog state", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("model")]),
    undefined,
    { kind: "loading" },
  );
  await on.screen.findByText("Checking model matches...");
  assert.equal(preview(0).dataset.matchState, "loading");
  assert.equal(writes(on).length, 0);
  assert.deepEqual(on.errors, []);
});

it("shows an unavailable catalog state", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("model")]),
    undefined,
    { kind: "unavailable" },
  );
  await on.screen.findByText(
    "Model matches are unavailable. The models here aren't given to you.",
  );
  assert.equal(preview(0).dataset.matchState, "unavailable");
  assert.equal(writes(on).length, 0);
  assert.deepEqual(on.errors, []);
});

it("shows a failed catalog state", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("model")]),
    undefined,
    { kind: "failed", error: "catalog refused" },
  );
  await on.screen.findByText("Model matches are unavailable. catalog refused");
  assert.equal(preview(0).dataset.matchState, "failed");
  assert.equal(writes(on).length, 0);
  assert.deepEqual(on.errors, []);
});

it("caps a long match list at ten and preserves existing blur commits", async () => {
  const on = await opened(
    <EmbeddedSettings />,
    ["read", "edit"],
    withOverrides([override("^model-")]),
    undefined,
    readyCatalog([
      providerRow(
        "provider-one",
        "Personal One",
        "Provider One",
        Array.from({ length: 11 }, (_, index) =>
          modelInfo(`model-${index}`, `Model ${index}`),
        ),
      ),
    ]),
  );
  await waitFor(() =>
    assert.equal(previewSummary(0)?.textContent, "11 matches, 11 applied"),
  );
  await expandPreview(on, 0);
  assert.equal(previewItems(0).length, 10);
  assert.equal(showAllButton(0).textContent, "Show all 11 models");
  assert.equal(writes(on).length, 0);

  fireEvent.input(pattern(0)!, { target: { value: "^model" } });
  await waitFor(() => assert.equal(preview(0).dataset.matchState, "ready"));
  assert.equal(writes(on).length, 0);
  fireEvent.focusOut(pattern(0)!, { relatedTarget: showAllButton(0) });
  await completed(on, 1);
  assert.equal(saved(on).overrides[0]?.pattern, "^model");
  assert.equal(writes(on).length, 1);

  await on.user.click(showAllButton(0));
  assert.equal(previewItems(0).length, 11);
  assert.equal(showAllButton(0).textContent, "Show fewer");
  assert.equal(showAllButton(0).getAttribute("aria-expanded"), "true");
  assert.equal(writes(on).length, 1);

  await on.user.click(showAllButton(0));
  assert.equal(previewItems(0).length, 10);
  assert.equal(showAllButton(0).textContent, "Show all 11 models");
  assert.equal(showAllButton(0).getAttribute("aria-expanded"), "false");
  assert.equal(writes(on).length, 1);
  assert.deepEqual(on.errors, []);
});

it("renders match counts read-only and keeps expansion controls locked", async () => {
  const on = await opened(
    <EmbeddedSettings readOnly />,
    ["read", "edit"],
    withOverrides([override("^model-")]),
    undefined,
    readyCatalog([
      providerRow(
        "provider-one",
        "Personal One",
        "Provider One",
        Array.from({ length: 11 }, (_, index) =>
          modelInfo(`model-${index}`, `Model ${index}`),
        ),
      ),
    ]),
  );
  await waitFor(() =>
    assert.equal(previewSummary(0)?.textContent, "11 matches, 11 applied"),
  );
  assertLocked();
  assert.equal(preview(0).hasAttribute("inert"), true);
  assert.equal(showAllButton(0).disabled, true);
  assert.equal(showAllButton(0).textContent, "Show all 11 models");
  assertNoSaveCancel(on);
  assert.equal(writes(on).length, 0);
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
