// The live runtime-model catalog and its compaction settings. Pure threshold decisions live in policy.ts.

import type {
  Api,
  CompactionPolicy,
  CompactionSettings,
  Model,
} from "@earendil-works/pi-roam/v1/worker";

import {
  type CatalogOverride,
  type CompiledModelOverride,
  compileModelOverrides,
  eligibleContextWindow,
  firstMatchingOverride,
} from "./model-matching.ts";
import {
  DEFAULT_BACKGROUND_TOKENS,
  DEFAULT_KEEP_RECENT_TOKENS,
  DEFAULT_RESERVE_TOKENS,
  DEFAULT_THRESHOLDS,
  policyForContext,
  type PolicyThresholds,
  validThresholds,
} from "./policy.ts";

export type { CatalogOverride } from "./model-matching.ts";

/** The runtime model fields the catalog needs. Provider is Pi Roam's provider-thing id, not a catalog provider type. */
type CatalogModel = Pick<
  Model<Api>,
  "id" | "name" | "provider" | "contextWindow"
>;

/** Stores provider and model identity separately so failed reads retain exact entries without parsing keys. */
type CatalogEntry = {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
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
  #rules: readonly CompiledModelOverride[] = [];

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

  /** Changes the default targets and ordered rules, compiling rules once and recomputing existing overrides. */
  configure(
    thresholds: PolicyThresholds,
    overrides: readonly CatalogOverride[] = [],
  ): boolean {
    if (!validThresholds(thresholds)) {
      return false;
    }
    const rules = compileModelOverrides(overrides);
    if (
      sameThresholds(this.#thresholds, thresholds) &&
      sameRules(this.#rules, rules)
    ) {
      return false;
    }
    this.#thresholds = thresholds;
    this.#rules = rules;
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
      const window = eligibleContextWindow(model);
      if (window === undefined) {
        continue;
      }
      windows.set(`${model.provider}/${model.id}`, {
        provider: model.provider,
        id: model.id,
        name: model.name ?? "",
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
      const rule = firstMatchingOverride(entry, this.#rules);
      const policy = policyForContext(
        entry.contextWindow,
        rule ?? this.#thresholds,
      );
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
      other.id !== entry.id ||
      other.name !== entry.name ||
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

/** Compare effective runtime fields; draft indexes are preview metadata only. */
function sameRules(
  before: readonly CompiledModelOverride[],
  after: readonly CompiledModelOverride[],
): boolean {
  return (
    before.length === after.length &&
    before.every((rule, index) => {
      const other = after[index];
      return (
        other !== undefined &&
        rule.regex.source === other.regex.source &&
        rule.regex.flags === other.regex.flags &&
        sameThresholds(rule, other)
      );
    })
  );
}
