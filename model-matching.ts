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
  | "blank"
  | "invalid-pattern"
  | "invalid-thresholds"
  | "disabled"
  | "ready";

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
