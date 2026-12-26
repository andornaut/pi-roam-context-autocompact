// Pure catalog eligibility and model-override matching shared by the runtime catalog and the Settings preview.

import {
  MIN_CONTEXT_WINDOW,
  type PolicyThresholds,
  validThresholds,
} from "./policy.ts";

/** The runtime model fields eligibility needs. */
export type CatalogModel = {
  readonly provider: string;
  readonly id: string;
  readonly name?: string | null | undefined;
  readonly contextWindow: number;
};

/** One eligible model identity used for matching. Extra catalog fields are preserved by the preview helpers. */
export type MatchingModel = {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  readonly contextWindow: number;
};

/** One model override in the token unit used by the policy. */
export type CatalogOverride = PolicyThresholds & {
  readonly pattern: string;
  readonly enabled: boolean;
};

/** An enabled, valid compiled rule and its position in the complete draft list. */
export type CompiledModelOverride = CatalogOverride & {
  readonly index: number;
  readonly regex: RegExp;
};

/** Why a draft rule has no effective applied models, or that it is ready to apply. */
export type OverrideMatchKind =
  "blank" | "invalid-pattern" | "invalid-thresholds" | "disabled" | "ready";

/** One raw match hidden by an earlier enabled, valid rule. */
export type ShadowedModel<T> = {
  readonly model: T;
  readonly earlierOverride: number;
};

/** Raw, effective and shadowed matches for one draft rule. */
export type OverrideMatches<T> = {
  readonly kind: OverrideMatchKind;
  readonly raw: readonly T[];
  readonly applied: readonly T[];
  readonly shadowed: readonly ShadowedModel<T>[];
};

/** The floored context window when the runtime would learn this model, otherwise `undefined`. */
export function eligibleContextWindow(model: CatalogModel): number | undefined {
  if (
    model.id.length === 0 ||
    model.provider.length === 0 ||
    !Number.isFinite(model.contextWindow)
  ) {
    return undefined;
  }
  const window = Math.floor(model.contextWindow);
  return window >= MIN_CONTEXT_WINDOW ? window : undefined;
}

/** Compile a trimmed, case-insensitive model regex. Blank and malformed patterns return `undefined`. */
export function compileModelPattern(pattern: string): RegExp | undefined {
  const source = pattern.trim();
  if (source.length === 0) {
    return undefined;
  }
  try {
    return new RegExp(source, "i");
  } catch {
    return undefined;
  }
}

/** Compile enabled, valid rules in list order. A malformed stored rule skips only itself. */
export function compileModelOverrides(
  overrides: readonly CatalogOverride[],
): readonly CompiledModelOverride[] {
  const rules: CompiledModelOverride[] = [];
  for (const [index, override] of overrides.entries()) {
    if (!override.enabled || !validThresholds(override)) {
      continue;
    }
    const regex = compileModelPattern(override.pattern);
    if (regex === undefined) {
      continue;
    }
    rules.push({ ...override, index, regex });
  }
  return rules;
}

/** Whether a rule matches either the model id or its display name. */
export function matchesModel(
  regex: RegExp,
  model: Pick<MatchingModel, "id" | "name">,
): boolean {
  return regex.test(model.id) || regex.test(model.name);
}

/** The first enabled, valid rule matching a model, which is the rule the runtime applies. */
export function firstMatchingOverride(
  model: Pick<MatchingModel, "id" | "name">,
  rules: readonly CompiledModelOverride[],
): CompiledModelOverride | undefined {
  return rules.find((candidate) => matchesModel(candidate.regex, model));
}

/**
 * Match every draft rule against the eligible catalog. Raw matches ignore precedence and enablement; applied matches
 * use the same first-enabled-valid-rule selection as the runtime. Disabled and invalid-threshold rules apply none.
 */
export function previewModelMatches<T extends MatchingModel>(
  models: readonly T[],
  overrides: readonly CatalogOverride[],
): readonly OverrideMatches<T>[] {
  const eligible = models.filter(
    (model) => eligibleContextWindow(model) !== undefined,
  );
  const rules = compileModelOverrides(overrides);
  const winners = eligible.map((model) => ({
    model,
    rule: firstMatchingOverride(model, rules),
  }));

  return overrides.map((override, index): OverrideMatches<T> => {
    if (override.pattern.trim().length === 0) {
      return { kind: "blank", raw: [], applied: [], shadowed: [] };
    }
    const regex = compileModelPattern(override.pattern);
    if (regex === undefined) {
      return { kind: "invalid-pattern", raw: [], applied: [], shadowed: [] };
    }

    const rawWithWinners = winners.filter(({ model }) =>
      matchesModel(regex, model),
    );
    const raw = rawWithWinners.map(({ model }) => model);
    const shadowed = rawWithWinners.flatMap(({ model, rule }) =>
      rule !== undefined && rule.index < index
        ? [{ model, earlierOverride: rule.index }]
        : [],
    );
    if (!override.enabled) {
      return { kind: "disabled", raw, applied: [], shadowed };
    }
    if (!validThresholds(override)) {
      return { kind: "invalid-thresholds", raw, applied: [], shadowed };
    }
    const applied = rawWithWinners.flatMap(({ model, rule }) =>
      rule?.index === index ? [model] : [],
    );
    return { kind: "ready", raw, applied, shadowed };
  });
}

/** The catalog fields needed to label and group preview rows. */
export type PreviewMatchModel = MatchingModel & {
  readonly accountName: string;
  readonly providerName: string;
};

/** The visible classification of one raw preview match. */
export type ModelMatchState = "applied" | "shadowed" | "not-applied";

/** One classified model row, retaining its shadowing rule when present. */
export type ModelMatchRow<T> = {
  readonly earlierOverride?: number;
  readonly model: T;
  readonly state: ModelMatchState;
};

/** One state within a provider, with its uncapped total and visible rows. */
export type ModelMatchStateGroup<T> = {
  readonly rows: readonly ModelMatchRow<T>[];
  readonly state: ModelMatchState;
  readonly total: number;
};

/** One provider's state groups, with its uncapped total. */
export type ModelMatchProviderGroup<T> = {
  readonly accountName: string;
  readonly provider: string;
  readonly providerName: string;
  readonly states: readonly ModelMatchStateGroup<T>[];
  readonly total: number;
};

/** Sorted provider groups after an optional global visible-row cap. */
export type GroupedModelMatches<T> = {
  readonly providers: readonly ModelMatchProviderGroup<T>[];
  readonly total: number;
  readonly visible: number;
};

const MODEL_MATCH_STATE_ORDER: readonly ModelMatchState[] = [
  "applied",
  "shadowed",
  "not-applied",
];

type MutableProviderGroup<T> = {
  accountName: string;
  provider: string;
  providerName: string;
  states: Map<ModelMatchState, ModelMatchRow<T>[]>;
  total: number;
};

function compareInsensitive(left: string, right: string): number {
  const foldedLeft = left.toLowerCase();
  const foldedRight = right.toLowerCase();
  if (foldedLeft < foldedRight) {
    return -1;
  }
  if (foldedLeft > foldedRight) {
    return 1;
  }
  return 0;
}

function matchModelKey(model: Pick<MatchingModel, "id" | "provider">): string {
  return `${model.provider.length}:${model.provider}${model.id}`;
}

/**
 * Classify and sort preview rows, then apply one global cap without losing state totals.
 * Disabled and invalid-threshold rules deliberately expose every raw row as Not applied.
 */
export function groupModelMatches<T extends PreviewMatchModel>(
  matches: OverrideMatches<T>,
  cap?: number,
): GroupedModelMatches<T> {
  const applied = new Set(matches.applied.map((model) => matchModelKey(model)));
  const shadowed = new Map(
    matches.shadowed.map(
      ({ earlierOverride, model }) =>
        [matchModelKey(model), earlierOverride] as const,
    ),
  );
  const rows = matches.raw.map((model): ModelMatchRow<T> => {
    const key = matchModelKey(model);
    if (matches.kind === "ready") {
      if (applied.has(key)) {
        return { model, state: "applied" };
      }
      const earlierOverride = shadowed.get(key);
      if (earlierOverride !== undefined) {
        return { earlierOverride, model, state: "shadowed" };
      }
    }
    return { model, state: "not-applied" };
  });

  const providers = new Map<string, MutableProviderGroup<T>>();
  for (const row of rows) {
    const { model } = row;
    let provider = providers.get(model.provider);
    if (provider === undefined) {
      provider = {
        accountName: model.accountName,
        provider: model.provider,
        providerName: model.providerName,
        states: new Map(),
        total: 0,
      };
      providers.set(model.provider, provider);
    }
    provider.total += 1;
    const stateRows = provider.states.get(row.state) ?? [];
    stateRows.push(row);
    provider.states.set(row.state, stateRows);
  }

  const allProviders: ModelMatchProviderGroup<T>[] = [];
  for (const provider of providers.values()) {
    const states: ModelMatchStateGroup<T>[] = [];
    for (const state of MODEL_MATCH_STATE_ORDER) {
      const stateRows = provider.states.get(state);
      if (stateRows !== undefined) {
        stateRows.sort(
          (left, right) =>
            compareInsensitive(left.model.name, right.model.name) ||
            compareInsensitive(left.model.id, right.model.id),
        );
        states.push({ rows: stateRows, state, total: stateRows.length });
      }
    }
    allProviders.push({
      accountName: provider.accountName,
      provider: provider.provider,
      providerName: provider.providerName,
      states,
      total: provider.total,
    });
  }
  allProviders.sort(
    (left, right) =>
      compareInsensitive(left.providerName, right.providerName) ||
      compareInsensitive(left.accountName, right.accountName) ||
      compareInsensitive(left.provider, right.provider),
  );
  const sortedRows = allProviders.flatMap((provider) =>
    provider.states.flatMap((stateGroup) => stateGroup.rows),
  );

  const visibleRows =
    cap === undefined
      ? sortedRows
      : sortedRows.slice(0, Math.max(0, Math.floor(cap)));
  const visibleRowSet = new Set(visibleRows);
  const visibleProviders = allProviders
    .map((provider) => {
      const states = provider.states
        .map((stateGroup) => ({
          rows: stateGroup.rows.filter((row) => visibleRowSet.has(row)),
          state: stateGroup.state,
          total: stateGroup.total,
        }))
        .filter((stateGroup) => stateGroup.rows.length > 0);
      return { ...provider, states };
    })
    .filter((provider) => provider.states.length > 0);
  return {
    providers: visibleProviders,
    total: rows.length,
    visible: visibleRows.length,
  };
}
