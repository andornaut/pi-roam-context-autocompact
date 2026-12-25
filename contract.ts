// The seeded compaction Settings kind. Values are stored in KiB, the unit people edit; workers convert them to tokens.
import {
  editor,
  int,
  method,
  obj,
  opt,
  type Static,
  viewer,
} from "@earendil-works/pi-roam/v1";

import { messages } from "./messages.ts";
import { piRoamContextAutocompactPlugin } from "./plugin.ts";

/** The seeded Settings thing's display name. */
export const SETTINGS_NAME = "Context autocompact";

/** One threshold in KiB. The maximum keeps token conversion safely below Number's integer limit. */
export const ThresholdKiB = int({ min: 1, max: 1_048_576 });

/** Both thresholds as stored and answered by `configure`. */
export const CompactionThresholds = obj({
  backgroundKiB: ThresholdKiB,
  blockingKiB: ThresholdKiB,
});

/** Both thresholds as stored and answered by `configure`. */
export type CompactionThresholds = Static<typeof CompactionThresholds>;

/** A change of either threshold; the other is kept. */
export const CompactionThresholdsChange = obj({
  backgroundKiB: opt(ThresholdKiB),
  blockingKiB: opt(ThresholdKiB),
});

/** One install-wide pair of advisory compaction thresholds, fixed at Pi and editable by people at Editor. */
export const CompactionSettingsKind = piRoamContextAutocompactPlugin.thing(
  "settings",
  {
    version: 1,
    state: { backgroundKiB: ThresholdKiB, blockingKiB: ThresholdKiB },
    methods: {
      configure: method(CompactionThresholdsChange, CompactionThresholds),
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
