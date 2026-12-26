import assert from "node:assert/strict";
import { it } from "node:test";

import { type CatalogOverride, CompactionCatalog } from "../catalog.ts";
import {
  DEFAULT_BACKGROUND_TOKENS,
  DEFAULT_KEEP_RECENT_TOKENS,
  DEFAULT_RESERVE_TOKENS,
  policyForContext,
  type PolicyThresholds,
} from "../policy.ts";

const LARGE_WINDOW = 1_048_576;
const KEY = "provider-thing-id/large";

function model(
  provider: string,
  id: string,
  name = id,
  contextWindow = LARGE_WINDOW,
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
  backgroundKiB = 256,
  blockingKiB = 1024,
  enabled = true,
): CatalogOverride {
  return {
    pattern,
    enabled,
    ...thresholds(backgroundKiB, blockingKiB),
  };
}

it("learns exact runtime provider/model keys through a live settings getter", () => {
  const catalog = new CompactionCatalog();
  const settings = catalog.settings;
  assert.deepEqual(settings.modelOverrides, {});
  assert.equal(settings.reserveTokens, DEFAULT_RESERVE_TOKENS);
  assert.equal(settings.keepRecentTokens, DEFAULT_KEEP_RECENT_TOKENS);
  assert.equal(settings.backgroundTokens, DEFAULT_BACKGROUND_TOKENS);

  assert.equal(
    catalog.refresh([
      model("provider-thing-id", "large", "Large model"),
      model("provider-thing-id", "small", "Small model", 262_144),
    ]),
    true,
  );
  const learned = settings.modelOverrides;
  assert.deepEqual(Object.keys(learned).sort(), [
    "provider-thing-id/large",
    "provider-thing-id/small",
  ]);
  assert.equal(learned[KEY]?.reserveTokens, 262_144);

  assert.equal(
    catalog.refresh([
      model("provider-thing-id", "large", "Large model"),
      model("provider-thing-id", "small", "Small model", 262_144),
    ]),
    false,
  );
  assert.strictEqual(settings.modelOverrides, learned);
});

it("updates changed context windows and display names and removes models no longer in the catalog", () => {
  const catalog = new CompactionCatalog();
  catalog.refresh([
    model("provider", "model", "Old name"),
    model("provider", "removed", "Removed", 262_144),
  ]);
  const before = catalog.modelOverrides;
  assert.equal(
    catalog.refresh([model("provider", "model", "New name", 2_097_152)]),
    true,
  );
  assert.notStrictEqual(catalog.modelOverrides, before);
  assert.deepEqual(Object.keys(catalog.modelOverrides), ["provider/model"]);
  assert.equal(
    catalog.modelOverrides["provider/model"]?.reserveTokens,
    1_310_720,
  );

  catalog.configure(thresholds(512, 768), [override("New name")]);
  const configured = catalog.modelOverrides;
  assert.equal(
    catalog.refresh([model("provider", "model", "New name", 2_097_152)]),
    false,
  );
  assert.strictEqual(catalog.modelOverrides, configured);
  assert.equal(
    catalog.refresh([model("provider", "model", "Renamed", 2_097_152)]),
    true,
  );
  assert.notStrictEqual(catalog.modelOverrides, configured);
});

it("recomputes existing overrides when targets change and keeps the last valid pair", () => {
  const catalog = new CompactionCatalog();
  catalog.refresh([model("provider", "model")]);
  const before = catalog.modelOverrides;

  assert.equal(catalog.configure(thresholds(256, 1024)), true);
  assert.notStrictEqual(catalog.modelOverrides, before);
  assert.equal(catalog.modelOverrides["provider/model"]?.reserveTokens, 16_384);
  assert.equal(
    catalog.modelOverrides["provider/model"]?.backgroundTokens,
    770_048,
  );

  const configured = catalog.modelOverrides;
  assert.equal(catalog.configure(thresholds(256, 1024)), false);
  assert.strictEqual(catalog.modelOverrides, configured);
  assert.equal(catalog.configure(thresholds(1024, 512)), false);
  assert.strictEqual(catalog.modelOverrides, configured);
});

it("uses the first matching enabled rule in list order and falls back to the default pair", () => {
  const catalog = new CompactionCatalog();
  catalog.refresh([model("provider", "model", "Mistral Large")]);
  const first = override("mistral", 128, 256);
  const second = override("large", 256, 512);
  const disabled = override("mistral", 512, 768, false);
  catalog.configure(thresholds(512, 768), [first, second, disabled]);
  assert.deepEqual(
    catalog.modelOverrides["provider/model"],
    policyForContext(LARGE_WINDOW, first),
  );

  catalog.configure(thresholds(512, 768), [second, first, disabled]);
  assert.deepEqual(
    catalog.modelOverrides["provider/model"],
    policyForContext(LARGE_WINDOW, second),
  );

  catalog.configure(thresholds(512, 768), [override("no-match", 128, 256)]);
  assert.deepEqual(
    catalog.modelOverrides["provider/model"],
    policyForContext(LARGE_WINDOW, thresholds(512, 768)),
  );
});

it("matches case-insensitively against both model id and display name", () => {
  const catalog = new CompactionCatalog();
  catalog.refresh([
    model("provider", "Mistral-5", "Unrelated display"),
    model("provider", "other", "Friendly Name"),
  ]);
  catalog.configure(thresholds(512, 768), [
    override("^mistral-5$", 128, 256),
    override("^friendly name$", 256, 512),
  ]);
  assert.deepEqual(
    catalog.modelOverrides["provider/Mistral-5"],
    policyForContext(LARGE_WINDOW, thresholds(128, 256)),
  );
  assert.deepEqual(
    catalog.modelOverrides["provider/other"],
    policyForContext(LARGE_WINDOW, thresholds(256, 512)),
  );
});

it("applies the same model rule independently at exact keys across providers", () => {
  const catalog = new CompactionCatalog();
  catalog.refresh([
    model("provider-one", "shared", "Shared display"),
    model("provider-two", "shared", "Shared display"),
  ]);
  catalog.configure(thresholds(512, 768), [override("shared", 128, 256)]);
  assert.deepEqual(Object.keys(catalog.modelOverrides).sort(), [
    "provider-one/shared",
    "provider-two/shared",
  ]);
  assert.deepEqual(
    catalog.modelOverrides["provider-one/shared"],
    catalog.modelOverrides["provider-two/shared"],
  );
  assert.deepEqual(
    catalog.modelOverrides["provider-one/shared"],
    policyForContext(LARGE_WINDOW, thresholds(128, 256)),
  );
});

it("skips invalid stored patterns and invalid rule pairs without hiding the catalog", () => {
  const catalog = new CompactionCatalog();
  catalog.refresh([
    model("provider", "model", "Model display"),
    model("provider", "other", "Other display"),
  ]);
  assert.doesNotThrow(() =>
    catalog.configure(thresholds(512, 768), [
      override("[[", 128, 256),
      override("model", 1024, 512),
      override("^Model display$", 256, 512),
    ]),
  );
  assert.deepEqual(Object.keys(catalog.modelOverrides).sort(), [
    "provider/model",
    "provider/other",
  ]);
  assert.deepEqual(
    catalog.modelOverrides["provider/model"],
    policyForContext(LARGE_WINDOW, thresholds(256, 512)),
  );
  assert.deepEqual(
    catalog.modelOverrides["provider/other"],
    policyForContext(LARGE_WINDOW, thresholds(512, 768)),
  );
});

it("ignores malformed and tiny catalog entries", () => {
  const catalog = new CompactionCatalog();
  assert.equal(
    catalog.refresh([
      model("", "model"),
      model("provider", ""),
      model("provider", "tiny", "Tiny", 1024),
      model("provider", "invalid", "Invalid", Number.NaN),
    ]),
    false,
  );
  assert.deepEqual(catalog.modelOverrides, {});
});

it("keeps failed provider entries by exact identity until later empty reads", () => {
  const catalog = new CompactionCatalog();
  const slashProvider = "provider/with/slash";
  const slashModel = model(slashProvider, "model", "Slash model");
  const ordinaryModel = model("ordinary", "model", "Ordinary model");

  assert.equal(catalog.refresh([slashModel, ordinaryModel]), true);
  const learned = catalog.modelOverrides;
  assert.deepEqual(Object.keys(learned).sort(), [
    "ordinary/model",
    "provider/with/slash/model",
  ]);

  assert.equal(
    catalog.refresh([ordinaryModel], new Set([slashProvider])),
    false,
  );
  assert.deepEqual(catalog.modelOverrides, learned);

  assert.equal(catalog.refresh([], new Set([slashProvider])), true);
  assert.deepEqual(Object.keys(catalog.modelOverrides), [
    "provider/with/slash/model",
  ]);
  assert.equal(
    catalog.modelOverrides["provider/with/slash/model"]?.reserveTokens,
    262_144,
  );

  assert.equal(catalog.refresh([]), true);
  assert.deepEqual(catalog.modelOverrides, {});
});
