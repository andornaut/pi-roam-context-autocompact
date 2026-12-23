// The seeded compaction Settings kind on the server: one atomically written pair of KiB values per Pi.
import { defineFacet, invalid } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";

import { CompactionSettingsKind, CompactionThresholds } from "./contract.ts";
import { messages } from "./messages.ts";
import { piRoamContextAutocompactPlugin } from "./plugin.ts";
import {
  HARD_TARGET_TOKENS,
  SOFT_TARGET_TOKENS,
  TOKENS_PER_KIB,
} from "./policy.ts";

const DEFAULT_SETTINGS: CompactionThresholds = {
  backgroundKiB: SOFT_TARGET_TOKENS / TOKENS_PER_KIB,
  blockingKiB: HARD_TARGET_TOKENS / TOKENS_PER_KIB,
};

const ThresholdsValue = piRoamContextAutocompactPlugin.thingValue(
  CompactionSettingsKind,
  "thresholds",
  {
    version: 1,
    schema: CompactionThresholds,
    empty: DEFAULT_SETTINGS,
  },
);

function checked(
  backgroundKiB: number,
  blockingKiB: number,
): CompactionThresholds {
  if (backgroundKiB >= blockingKiB) {
    throw invalid(
      "args",
      "pi-roam-context-autocompact: background must be smaller than blocking",
      {
        message: messages.message("thresholdOrder"),
      },
    );
  }
  return { backgroundKiB, blockingKiB };
}

export default defineFacet((host) => {
  thingServer(host, CompactionSettingsKind, {
    values: [ThresholdsValue],
    implement: ({ self, thing }) => {
      const value = ThresholdsValue.at(self, thing);
      const stored = value.value;
      return {
        backgroundKiB: () =>
          self.derive([stored], ([now]) => now.backgroundKiB),
        blockingKiB: () => self.derive([stored], ([now]) => now.blockingKiB),
        configure: async (change, ctx) => {
          let written = { ...DEFAULT_SETTINGS };
          await value.update((now) => {
            written = checked(
              change.backgroundKiB ?? now.backgroundKiB,
              change.blockingKiB ?? now.blockingKiB,
            );
            return written;
          }, ctx);
          return written;
        },
      };
    },
    making: async ({ input, thing }, ctx) => {
      await ThresholdsValue.start(
        thing,
        checked(
          input.backgroundKiB ?? DEFAULT_SETTINGS.backgroundKiB,
          input.blockingKiB ?? DEFAULT_SETTINGS.blockingKiB,
        ),
        ctx,
      );
    },
  });
});
