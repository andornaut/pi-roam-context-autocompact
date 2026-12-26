import assert from "node:assert/strict";
import { it } from "node:test";

import { CompactionCatalog } from "../catalog.ts";
import {
  type CatalogOverride,
  compileModelOverrides,
  compileModelPattern,
  eligibleContextWindow,
  firstMatchingOverride,
  matchesModel,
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
