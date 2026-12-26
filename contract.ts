// The seeded compaction Settings kind. Values are stored in KiB, the unit people edit; workers convert them to tokens.
import {
  arr,
  bool,
  checkValue,
  editor,
  int,
  method,
  obj,
  opt,
  type Static,
  str,
  viewer,
} from "@earendil-works/pi-roam/v1";

import { messages } from "./messages.ts";
import { piRoamContextAutocompactPlugin } from "./plugin.ts";
import {
  BACKGROUND_TARGET_TOKENS,
  BLOCKING_TARGET_TOKENS,
  TOKENS_PER_KIB,
} from "./policy.ts";

/** The seeded Settings thing's display name. */
export const SETTINGS_NAME = "Context autocompact";

/** One threshold in KiB. The maximum keeps token conversion safely below Number's integer limit. */
export const MAX_THRESHOLD_KIB = 1_048_576;
export const ThresholdKiB = int({ min: 1, max: MAX_THRESHOLD_KIB });

/** Version 1's pair, retained for old holders, pending makes and stored-row migration. */
export const CompactionSettingsV1 = obj({
  backgroundKiB: ThresholdKiB,
  blockingKiB: ThresholdKiB,
});
export type CompactionSettingsV1 = Static<typeof CompactionSettingsV1>;

/** The original public name for the version 1 pair. */
export const CompactionThresholds = CompactionSettingsV1;
export type CompactionThresholds = CompactionSettingsV1;

/** A change of either version 1 threshold; the other is kept. */
export const CompactionThresholdsChange = obj({
  backgroundKiB: opt(ThresholdKiB),
  blockingKiB: opt(ThresholdKiB),
});

/** One ordered model-regex override. Patterns are trimmed before validation and storage. */
export const CompactionOverride = obj({
  pattern: str({ min: 1, max: 500 }),
  enabled: bool(),
  backgroundKiB: ThresholdKiB,
  blockingKiB: ThresholdKiB,
});
export type CompactionOverride = Static<typeof CompactionOverride>;

/** The ordered overrides, with list order significant at runtime. */
export const CompactionOverrides = arr(CompactionOverride, { max: 100 });

/** The complete version 2 value: the default pair and its ordered model overrides. */
export const CompactionSettings = obj({
  backgroundKiB: ThresholdKiB,
  blockingKiB: ThresholdKiB,
  overrides: CompactionOverrides,
});
export type CompactionSettings = Static<typeof CompactionSettings>;

/** A candidate change. The server completes it against the current value before validating and writing atomically. */
export const CompactionSettingsChange = obj({
  backgroundKiB: opt(ThresholdKiB),
  blockingKiB: opt(ThresholdKiB),
  overrides: opt(CompactionOverrides),
});
export type CompactionSettingsChange = Static<typeof CompactionSettingsChange>;

/** The original default pair with no model overrides. */
export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = {
  backgroundKiB: BACKGROUND_TARGET_TOKENS / TOKENS_PER_KIB,
  blockingKiB: BLOCKING_TARGET_TOKENS / TOKENS_PER_KIB,
  overrides: [],
};

export const MAX_OVERRIDE_PATTERN_LENGTH = 500;
export const MAX_OVERRIDES = 100;

/** Why a complete candidate cannot be written. The form and server share these keys and their messages. */
export type CompactionSettingsProblem =
  | "invalidSettings"
  | "thresholdBounds"
  | "thresholdOrder"
  | "tooManyOverrides"
  | "blankPattern"
  | "patternTooLong"
  | "invalidPattern"
  | "duplicatePattern";

/** Return a copy with every model pattern in its stored, trimmed representation. */
export function normalizeCompactionSettings(
  settings: CompactionSettings,
): CompactionSettings {
  return {
    ...settings,
    overrides: settings.overrides.map((override) => ({
      ...override,
      pattern: override.pattern.trim(),
    })),
  };
}

function validThreshold(value: number): boolean {
  return (
    Number.isSafeInteger(value) && value >= 1 && value <= MAX_THRESHOLD_KIB
  );
}

function validPattern(pattern: string): boolean {
  try {
    new RegExp(pattern, "i");
    return true;
  } catch {
    return false;
  }
}

/** Validate the complete normalized candidate, including cross-field and duplicate rules. */
export function compactionSettingsProblem(
  settings: CompactionSettings,
): CompactionSettingsProblem | undefined {
  const candidate = normalizeCompactionSettings(settings);
  if (candidate.overrides.length > MAX_OVERRIDES) {
    return "tooManyOverrides";
  }
  if (
    !validThreshold(candidate.backgroundKiB) ||
    !validThreshold(candidate.blockingKiB)
  ) {
    return "thresholdBounds";
  }
  if (candidate.backgroundKiB >= candidate.blockingKiB) {
    return "thresholdOrder";
  }
  const patterns = new Set<string>();
  for (const override of candidate.overrides) {
    if (override.pattern.length === 0) {
      return "blankPattern";
    }
    if (override.pattern.length > MAX_OVERRIDE_PATTERN_LENGTH) {
      return "patternTooLong";
    }
    if (!validPattern(override.pattern)) {
      return "invalidPattern";
    }
    if (patterns.has(override.pattern)) {
      return "duplicatePattern";
    }
    patterns.add(override.pattern);
    if (
      !validThreshold(override.backgroundKiB) ||
      !validThreshold(override.blockingKiB)
    ) {
      return "thresholdBounds";
    }
    if (override.backgroundKiB >= override.blockingKiB) {
      return "thresholdOrder";
    }
  }
  return checkValue(CompactionSettings, candidate) === undefined
    ? undefined
    : "invalidSettings";
}

/** Migrate a version 1 pair without changing its values, adding only the empty ordered override list. */
export function migrateCompactionSettings(
  old: unknown,
  from: number,
): CompactionSettings {
  if (from !== 1) {
    throw new RangeError(`Unsupported compaction schema version ${from}`);
  }
  if (checkValue(CompactionSettingsV1, old) !== undefined) {
    return DEFAULT_COMPACTION_SETTINGS;
  }
  const pair = old as CompactionSettingsV1;
  const candidate: CompactionSettings = {
    backgroundKiB: pair.backgroundKiB,
    blockingKiB: pair.blockingKiB,
    overrides: [],
  };
  return compactionSettingsProblem(candidate) === undefined
    ? candidate
    : DEFAULT_COMPACTION_SETTINGS;
}

/** Version 1's kind, retained so version 2 can evolve it and older holders can be mapped. */
export const CompactionSettingsKindV1 = piRoamContextAutocompactPlugin.thing(
  "settings",
  {
    version: 1,
    state: { backgroundKiB: ThresholdKiB, blockingKiB: ThresholdKiB },
    methods: {
      configure: method(CompactionThresholdsChange, CompactionSettingsV1),
    },
    ticks: {
      read: {
        label: messages.message("tickRead"),
        gives: ["backgroundKiB", "blockingKiB"],
        atLeast: viewer,
      },
      edit: {
        label: messages.message("tickEdit"),
        for: "people",
        gives: ["read", "configure"],
        atLeast: editor,
      },
    },
    input: obj({
      backgroundKiB: opt(ThresholdKiB),
      blockingKiB: opt(ThresholdKiB),
    }),
    seed: { name: SETTINGS_NAME, input: {} },
  },
);

/** One Pi-wide default pair and ordered model overrides, editable by people at Editor. */
export const CompactionSettingsKind = CompactionSettingsKindV1.evolve(
  (e) =>
    e
      .addState("overrides", CompactionOverrides)
      .changeTick("read", {
        gives: ["backgroundKiB", "blockingKiB", "overrides"],
      })
      .method("configure", CompactionSettingsChange, CompactionSettings),
  { input: CompactionSettingsChange, seed: { name: SETTINGS_NAME, input: {} } },
);
