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
type CatalogModel = Pick<Model<Api>, "id" | "provider" | "contextWindow">;

/** Stores provider identity separately so failed reads retain exact entries without parsing `provider/modelId` keys. */
type CatalogEntry = {
  readonly provider: string;
  readonly contextWindow: number;
};

/**
 * Runtime models learned from Durable's hooks and their current overrides. Refreshing an unchanged catalog preserves
 * the overrides object's identity; changing it or the targets replaces the object, which the settings getter returns.
 */
export class CompactionCatalog {
  #windows: ReadonlyMap<string, CatalogEntry> = new Map();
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

  /**
   * Learns a runtime catalog. Previous entries survive only for providers in `failedProviders` whose reads threw.
   * Successful reads replace them, including with an empty catalog; other absent providers lose them. Returns whether
   * the learned model windows changed.
   */
  refresh(
    models: readonly CatalogModel[],
    failedProviders: ReadonlySet<string> = new Set<string>(),
  ): boolean {
    const windows = new Map<string, CatalogEntry>();
    for (const [key, entry] of this.#windows) {
      if (failedProviders.has(entry.provider)) {
        windows.set(key, entry);
      }
    }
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
      windows.set(`${model.provider}/${model.id}`, {
        provider: model.provider,
        contextWindow: window,
      });
    }
    if (sameWindows(this.#windows, windows)) {
      return false;
    }

    this.#windows = windows;
    this.#overrides = this.#overridesFor(windows);
    return true;
  }

  #overridesFor(
    windows: ReadonlyMap<string, CatalogEntry>,
  ): Readonly<Record<string, CompactionPolicy>> {
    const overrides: [string, CompactionPolicy][] = [];
    for (const [key, entry] of windows) {
      const policy = policyForContext(entry.contextWindow, this.#thresholds);
      if (policy !== undefined) {
        overrides.push([key, policy]);
      }
    }
    return Object.fromEntries(overrides);
  }
}

function sameWindows(
  before: ReadonlyMap<string, CatalogEntry>,
  after: ReadonlyMap<string, CatalogEntry>,
): boolean {
  if (before.size !== after.size) {
    return false;
  }
  for (const [key, entry] of before) {
    const other = after.get(key);
    if (
      other === undefined ||
      other.provider !== entry.provider ||
      other.contextWindow !== entry.contextWindow
    ) {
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
    before.backgroundTargetTokens === after.backgroundTargetTokens &&
    before.blockingTargetTokens === after.blockingTargetTokens
  );
}
