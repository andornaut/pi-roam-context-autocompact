// The live runtime-model catalog and its compaction settings. Pure threshold decisions live in policy.ts.

import type {
  Api,
  CompactionPolicy,
  CompactionSettings,
  Model,
} from "@earendil-works/pi-roam/v1/worker";

import {
  DEFAULT_BACKGROUND_TOKENS,
  DEFAULT_KEEP_RECENT_TOKENS,
  DEFAULT_RESERVE_TOKENS,
  DEFAULT_THRESHOLDS,
  MIN_CONTEXT_WINDOW,
  policyForContext,
  type PolicyThresholds,
  validThresholds,
} from "./policy.ts";

/** The runtime model fields the catalog needs. Provider is Pi Roam's provider-thing id, not a catalog provider type. */
export type CatalogModel = Pick<
  Model<Api>,
  "id" | "provider" | "contextWindow"
>;

/**
 * Runtime models learned from Durable's hooks and their current overrides. Refreshing an unchanged catalog preserves
 * the overrides object's identity; changing it or the targets replaces the object, which the settings getter returns.
 */
export class CompactionCatalog {
  #windows: ReadonlyMap<string, number> = new Map();
  #overrides: Readonly<Record<string, CompactionPolicy>> = {};
  #thresholds: PolicyThresholds = DEFAULT_THRESHOLDS;

  /** Harness-wide defaults for models not learned yet, with live per-model overrides. */
  readonly settings: CompactionSettings;

  constructor() {
    const readModelOverrides = () => this.modelOverrides;
    this.settings = {
      enabled: true,
      reserveTokens: DEFAULT_RESERVE_TOKENS,
      keepRecentTokens: DEFAULT_KEEP_RECENT_TOKENS,
      backgroundTokens: DEFAULT_BACKGROUND_TOKENS,
      get modelOverrides() {
        return readModelOverrides();
      },
    };
  }

  /** The current exact `provider/modelId` overrides, keyed with Pi Roam's runtime provider-thing id. */
  get modelOverrides(): Readonly<Record<string, CompactionPolicy>> {
    return this.#overrides;
  }

  /** The targets used for the next override computation. */
  get thresholds(): PolicyThresholds {
    return this.#thresholds;
  }

  /** Changes the targets and recomputes existing overrides. Returns whether the targets changed. */
  configure(thresholds: PolicyThresholds): boolean {
    if (
      !validThresholds(thresholds) ||
      sameThresholds(this.#thresholds, thresholds)
    ) {
      return false;
    }
    this.#thresholds = thresholds;
    this.#overrides = this.#overridesFor(this.#windows);
    return true;
  }

  /** Learns a runtime catalog. Returns whether the overrides changed. */
  refresh(models: readonly CatalogModel[]): boolean {
    const windows = new Map<string, number>();
    for (const model of models) {
      if (model.id.length === 0 || model.provider.length === 0) {
        continue;
      }
      if (!Number.isFinite(model.contextWindow)) {
        continue;
      }
      const window = Math.floor(model.contextWindow);
      if (window < MIN_CONTEXT_WINDOW) {
        continue;
      }
      windows.set(`${model.provider}/${model.id}`, window);
    }
    if (sameWindows(this.#windows, windows)) {
      return false;
    }

    this.#windows = windows;
    this.#overrides = this.#overridesFor(windows);
    return true;
  }

  #overridesFor(
    windows: ReadonlyMap<string, number>,
  ): Readonly<Record<string, CompactionPolicy>> {
    const overrides: [string, CompactionPolicy][] = [];
    for (const [key, window] of windows) {
      const policy = policyForContext(window, this.#thresholds);
      if (policy !== undefined) {
        overrides.push([key, policy]);
      }
    }
    return Object.fromEntries(overrides);
  }
}

function sameWindows(
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
): boolean {
  if (before.size !== after.size) {
    return false;
  }
  for (const [key, window] of before) {
    if (after.get(key) !== window) {
      return false;
    }
  }
  return true;
}

function sameThresholds(
  before: PolicyThresholds,
  after: PolicyThresholds,
): boolean {
  return (
    before.softTargetTokens === after.softTargetTokens &&
    before.hardTargetTokens === after.hardTargetTokens
  );
}
