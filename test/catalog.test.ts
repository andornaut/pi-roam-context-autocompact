import assert from "node:assert/strict";
import { it } from "node:test";

import { CompactionCatalog } from "../catalog.ts";
import {
  DEFAULT_BACKGROUND_TOKENS,
  DEFAULT_KEEP_RECENT_TOKENS,
  DEFAULT_RESERVE_TOKENS,
} from "../policy.ts";

const LARGE_WINDOW = 1_048_576;

it("learns exact runtime provider/model keys through a live settings getter", () => {
  const catalog = new CompactionCatalog();
  const settings = catalog.settings;
  assert.deepEqual(settings.modelOverrides, {});
  assert.equal(settings.reserveTokens, DEFAULT_RESERVE_TOKENS);
  assert.equal(settings.keepRecentTokens, DEFAULT_KEEP_RECENT_TOKENS);
  assert.equal(settings.backgroundTokens, DEFAULT_BACKGROUND_TOKENS);

  assert.equal(
    catalog.refresh([
      {
        provider: "provider-thing-id",
        id: "large",
        contextWindow: LARGE_WINDOW,
      },
      { provider: "provider-thing-id", id: "small", contextWindow: 262_144 },
    ]),
    true,
  );
  const learned = settings.modelOverrides;
  assert.deepEqual(Object.keys(learned).sort(), [
    "provider-thing-id/large",
    "provider-thing-id/small",
  ]);
  assert.equal(learned["provider-thing-id/large"]?.reserveTokens, 262_144);

  assert.equal(
    catalog.refresh([
      {
        provider: "provider-thing-id",
        id: "large",
        contextWindow: LARGE_WINDOW,
      },
      { provider: "provider-thing-id", id: "small", contextWindow: 262_144 },
    ]),
    false,
  );
  assert.strictEqual(settings.modelOverrides, learned);
});

it("updates changed context windows and removes models no longer in the catalog", () => {
  const catalog = new CompactionCatalog();
  catalog.refresh([
    { provider: "provider", id: "model", contextWindow: LARGE_WINDOW },
    { provider: "provider", id: "removed", contextWindow: 262_144 },
  ]);
  const before = catalog.modelOverrides;
  assert.equal(
    catalog.refresh([
      { provider: "provider", id: "model", contextWindow: 2_097_152 },
    ]),
    true,
  );
  assert.notStrictEqual(catalog.modelOverrides, before);
  assert.deepEqual(Object.keys(catalog.modelOverrides), ["provider/model"]);
  assert.equal(
    catalog.modelOverrides["provider/model"]?.reserveTokens,
    1_310_720,
  );
});

it("recomputes existing overrides when targets change and keeps the last valid pair", () => {
  const catalog = new CompactionCatalog();
  catalog.refresh([
    { provider: "provider", id: "model", contextWindow: LARGE_WINDOW },
  ]);
  const before = catalog.modelOverrides;

  assert.equal(
    catalog.configure({
      backgroundTargetTokens: 256 * 1024,
      blockingTargetTokens: 1024 * 1024,
    }),
    true,
  );
  assert.notStrictEqual(catalog.modelOverrides, before);
  assert.equal(catalog.modelOverrides["provider/model"]?.reserveTokens, 16_384);
  assert.equal(
    catalog.modelOverrides["provider/model"]?.backgroundTokens,
    770_048,
  );

  const configured = catalog.modelOverrides;
  assert.equal(
    catalog.configure({
      backgroundTargetTokens: 256 * 1024,
      blockingTargetTokens: 1024 * 1024,
    }),
    false,
  );
  assert.strictEqual(catalog.modelOverrides, configured);
  assert.equal(
    catalog.configure({
      backgroundTargetTokens: 1024 * 1024,
      blockingTargetTokens: 512 * 1024,
    }),
    false,
  );
  assert.strictEqual(catalog.modelOverrides, configured);
});

it("ignores malformed and tiny catalog entries", () => {
  const catalog = new CompactionCatalog();
  assert.equal(
    catalog.refresh([
      { provider: "", id: "model", contextWindow: LARGE_WINDOW },
      { provider: "provider", id: "", contextWindow: LARGE_WINDOW },
      { provider: "provider", id: "tiny", contextWindow: 1024 },
      { provider: "provider", id: "invalid", contextWindow: Number.NaN },
    ]),
    false,
  );
  assert.deepEqual(catalog.modelOverrides, {});
});

it("keeps failed provider entries by exact identity until later empty reads", () => {
  const catalog = new CompactionCatalog();
  const slashProvider = "provider/with/slash";
  const slashModel = {
    provider: slashProvider,
    id: "model",
    contextWindow: LARGE_WINDOW,
  };
  const ordinaryModel = {
    provider: "ordinary",
    id: "model",
    contextWindow: LARGE_WINDOW,
  };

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
