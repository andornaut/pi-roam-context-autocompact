import assert from "node:assert/strict";
import { it } from "node:test";

import { CompactionCatalog } from "../catalog.ts";
import {
  type CatalogOverride,
  compileModelOverrides,
  compileModelPattern,
  eligibleContextWindow,
  firstMatchingOverride,
  groupModelMatches,
  matchesModel,
  type OverrideMatches,
  previewModelMatches,
} from "../model-matching.ts";
import { policyForContext, type PolicyThresholds } from "../policy.ts";

const LARGE_WINDOW = 1_048_576;

function model(
  id: string,
  name = id,
  contextWindow = LARGE_WINDOW,
  provider = "provider",
) {
  return { provider, id, name, contextWindow };
}

function offeredModel(
  id: string,
  name: string,
  provider = "provider",
  providerName = "Provider",
  accountName = "Account",
) {
  return {
    ...model(id, name, LARGE_WINDOW, provider),
    accountName,
    providerName,
  };
}

function thresholds(
  backgroundKiB: number,
  blockingKiB: number,
): PolicyThresholds {
  return {
    backgroundTargetTokens: backgroundKiB * 1024,
    blockingTargetTokens: blockingKiB * 1024,
  };
}

function override(
  pattern: string,
  enabled = true,
  backgroundKiB = 256,
  blockingKiB = 1024,
): CatalogOverride {
  return {
    pattern,
    enabled,
    ...thresholds(backgroundKiB, blockingKiB),
  };
}

const ids = (models: readonly { readonly id: string }[]) =>
  models.map(({ id }) => id);

it("accepts only complete model identities with eligible finite context windows", () => {
  assert.equal(eligibleContextWindow(model("model", "Model", 4096.9)), 4096);
  assert.equal(
    eligibleContextWindow(model("model", "Model", 4095.99)),
    undefined,
  );
  assert.equal(
    eligibleContextWindow(model("model", "Model", Number.NaN)),
    undefined,
  );
  assert.equal(
    eligibleContextWindow(model("model", "Model", Number.POSITIVE_INFINITY)),
    undefined,
  );
  assert.equal(eligibleContextWindow(model("", "Model")), undefined);
  assert.equal(
    eligibleContextWindow(model("model", "Model", LARGE_WINDOW, "")),
    undefined,
  );
});

it("trims patterns and matches case-insensitively against ids and display names", () => {
  const byId = compileModelPattern("  ^mistral-5$  ");
  const byName = compileModelPattern("^friendly name$");
  assert.ok(byId);
  assert.ok(byName);
  assert.equal(matchesModel(byId, model("MISTRAL-5", "Other")), true);
  assert.equal(matchesModel(byName, model("other", "Friendly Name")), true);
  assert.equal(matchesModel(byId, model("other", "Other")), false);
  assert.equal(compileModelPattern("   "), undefined);
  assert.equal(compileModelPattern("[["), undefined);
});

it("compiles only enabled valid rules and preserves their draft indexes", () => {
  const rules = compileModelOverrides([
    override("first"),
    override("disabled", false),
    override("   "),
    override("[["),
    override("invalid-pair", true, 1024, 512),
    override("second"),
  ]);
  assert.deepEqual(
    rules.map(({ index }) => index),
    [0, 5],
  );
  assert.equal(firstMatchingOverride(model("first second"), rules)?.index, 0);
});

it("separates raw matches from applied matches and identifies earlier winners", () => {
  const models = [
    model("Mistral-5", "Large model"),
    model("other", "Friendly Name"),
    model("tiny", "Mistral tiny", 1024),
  ];
  const results = previewModelMatches(models, [
    override("^mistral-5$"),
    override("^friendly name$"),
    override("mistral|friendly"),
  ]);

  assert.deepEqual(
    results.map(({ raw }) => ids(raw)),
    [["Mistral-5"], ["other"], ["Mistral-5", "other"]],
  );
  assert.deepEqual(
    results.map(({ applied }) => ids(applied)),
    [["Mistral-5"], ["other"], []],
  );
  assert.deepEqual(
    results[2]?.shadowed.map(({ earlierOverride, model: matched }) => ({
      id: matched.id,
      earlierOverride,
    })),
    [
      { id: "Mistral-5", earlierOverride: 0 },
      { id: "other", earlierOverride: 1 },
    ],
  );
});

it("skips disabled and invalid earlier rules when selecting the applied winner", () => {
  const matched = model("model", "Model");
  const overrides = [
    override("model", false),
    override("[["),
    override("model", true, 1024, 512),
    override("model"),
    override("model"),
  ];
  const results = previewModelMatches([matched], overrides);

  assert.equal(results[0]?.kind, "disabled");
  assert.deepEqual(ids(results[0]?.raw ?? []), ["model"]);
  assert.deepEqual(results[0]?.applied, []);
  assert.equal(results[1]?.kind, "invalid-pattern");
  assert.equal(results[2]?.kind, "invalid-thresholds");
  assert.deepEqual(ids(results[2]?.raw ?? []), ["model"]);
  assert.deepEqual(results[2]?.applied, []);
  assert.deepEqual(ids(results[3]?.applied ?? []), ["model"]);
  assert.deepEqual(results[4]?.applied, []);
  assert.equal(results[4]?.shadowed[0]?.earlierOverride, 3);
});

it("keeps would-match results and earlier shadowing for a disabled rule", () => {
  const matched = model("model", "Model");
  const results = previewModelMatches(
    [matched],
    [override("model"), override("model", false)],
  );
  assert.equal(results[1]?.kind, "disabled");
  assert.deepEqual(results[1]?.raw, [matched]);
  assert.deepEqual(results[1]?.applied, []);
  assert.deepEqual(results[1]?.shadowed, [
    { model: matched, earlierOverride: 0 },
  ]);
});

it("distinguishes blank, invalid and zero-match drafts", () => {
  const results = previewModelMatches(
    [model("model")],
    [override("   "), override("[["), override("missing")],
  );
  assert.deepEqual(results[0], {
    kind: "blank",
    raw: [],
    applied: [],
    shadowed: [],
  });
  assert.deepEqual(results[1], {
    kind: "invalid-pattern",
    raw: [],
    applied: [],
    shadowed: [],
  });
  assert.deepEqual(results[2], {
    kind: "ready",
    raw: [],
    applied: [],
    shadowed: [],
  });
});

it("selects the same applied rule as the runtime catalog", () => {
  const models = [model("one", "Shared"), model("two", "Shared")];
  const overrides = [override("one"), override("shared"), override("two")];
  const defaults = thresholds(512, 768);
  const catalog = new CompactionCatalog();
  catalog.refresh(models);
  catalog.configure(defaults, overrides);
  const results = previewModelMatches(models, overrides);

  for (const matched of models) {
    const winner = results.findIndex(({ applied }) =>
      applied.some((candidate) => candidate === matched),
    );
    const expected = policyForContext(
      matched.contextWindow,
      winner === -1 ? defaults : overrides[winner]!,
    );
    assert.deepEqual(
      catalog.modelOverrides[`${matched.provider}/${matched.id}`],
      expected,
    );
  }
});

it("classifies grouped rows and ignores shadowing for inactive rules", () => {
  const applied = offeredModel("applied", "Applied");
  const shadowed = offeredModel("shadowed", "Shadowed");
  const leftover = offeredModel("leftover", "Leftover");
  const ready: OverrideMatches<typeof applied> = {
    kind: "ready",
    raw: [leftover, shadowed, applied],
    applied: [applied],
    shadowed: [{ model: shadowed, earlierOverride: 3 }],
  };
  const grouped = groupModelMatches(ready);
  assert.deepEqual(
    grouped.providers[0]?.states.map(({ state, total }) => ({ state, total })),
    [
      { state: "applied", total: 1 },
      { state: "shadowed", total: 1 },
      { state: "not-applied", total: 1 },
    ],
  );
  assert.equal(
    grouped.providers[0]?.states[1]?.rows[0]?.earlierOverride,
    3,
  );
  assert.equal(grouped.providers[0]?.states[2]?.rows[0]?.model, leftover);

  for (const kind of ["disabled", "invalid-thresholds"] as const) {
    const inactive = groupModelMatches({
      kind,
      raw: [shadowed],
      applied: [],
      shadowed: [{ model: shadowed, earlierOverride: 0 }],
    });
    assert.equal(inactive.providers[0]?.states.length, 1);
    assert.equal(inactive.providers[0]?.states[0]?.state, "not-applied");
    assert.equal(
      inactive.providers[0]?.states[0]?.rows[0]?.earlierOverride,
      undefined,
    );
  }
});

it("sorts providers by display name, account and ID without case sensitivity", () => {
  const rows = [
    offeredModel("z", "Z", "provider-z", "Same", "beta"),
    offeredModel("b", "B", "provider-b", "Same", "alpha"),
    offeredModel("c", "C", "provider-c", "Same", "Beta"),
    offeredModel("a", "A", "provider-a", "same", "Alpha"),
  ];
  const grouped = groupModelMatches({
    kind: "ready",
    raw: rows,
    applied: rows,
    shadowed: [],
  });
  assert.deepEqual(
    grouped.providers.map(({ provider }) => provider),
    ["provider-a", "provider-b", "provider-c", "provider-z"],
  );
});

it("uses model IDs to break display-name ties case-insensitively", () => {
  const rows = [offeredModel("b", "Same"), offeredModel("A", "same")];
  const grouped = groupModelMatches({
    kind: "ready",
    raw: rows,
    applied: rows,
    shadowed: [],
  });
  assert.deepEqual(
    grouped.providers[0]?.states[0]?.rows.map(({ model }) => model.id),
    ["A", "b"],
  );
});

it("sorts all rows before one global cap and retains uncapped state totals", () => {
  const a1 = offeredModel("a-1", "alpha", "provider-a", "Alpha", "Same");
  const a2 = offeredModel("a-2", "Zulu", "provider-a", "Alpha", "Same");
  const a3 = offeredModel("a-3", "beta", "provider-a", "Alpha", "Same");
  const aShadow = offeredModel(
    "a-shadow",
    "Shadow",
    "provider-a",
    "Alpha",
    "Same",
  );
  const aLeft = offeredModel("a-left", "Left", "provider-a", "Alpha", "Same");
  const b1 = offeredModel("b-1", "Beta", "provider-b", "beta", "Same");
  const bLeft = offeredModel("b-left", "Left", "provider-b", "beta", "Same");
  const matches: OverrideMatches<typeof a1> = {
    kind: "ready",
    raw: [bLeft, aShadow, a3, b1, aLeft, a2, a1],
    applied: [a1, a2, a3, b1],
    shadowed: [{ model: aShadow, earlierOverride: 0 }],
  };

  const all = groupModelMatches(matches);
  assert.equal(all.total, 7);
  assert.equal(all.visible, 7);
  assert.deepEqual(
    all.providers.map(({ provider }) => provider),
    ["provider-a", "provider-b"],
  );
  assert.deepEqual(
    all.providers[0]?.states.map(({ state }) => state),
    ["applied", "shadowed", "not-applied"],
  );
  assert.deepEqual(
    all.providers[0]?.states[0]?.rows.map(({ model }) => model.id),
    ["a-1", "a-3", "a-2"],
  );
  assert.deepEqual(
    all.providers[1]?.states.map(({ state }) => state),
    ["applied", "not-applied"],
  );

  const capped = groupModelMatches(matches, 2);
  assert.equal(capped.total, 7);
  assert.equal(capped.visible, 2);
  assert.equal(capped.providers.length, 1);
  assert.equal(capped.providers[0]?.states.length, 1);
  assert.equal(capped.providers[0]?.states[0]?.total, 3);
  assert.deepEqual(
    capped.providers[0]?.states[0]?.rows.map(({ model }) => model.id),
    ["a-1", "a-3"],
  );

  const acrossProviders = groupModelMatches(matches, 6);
  assert.equal(acrossProviders.visible, 6);
  assert.deepEqual(
    acrossProviders.providers.map(({ provider }) => provider),
    ["provider-a", "provider-b"],
  );
  assert.deepEqual(
    acrossProviders.providers[1]?.states.map(({ state }) => state),
    ["applied"],
  );
});
