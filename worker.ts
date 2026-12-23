// The advisory compaction policy on a session's worker. Durable reads the settings' modelOverrides getter at every
// policy resolution; generation and compaction hooks keep its runtime catalog current without storing model content.

import { contribute, defineFacet, withTicks } from "@earendil-works/pi-roam/v1";
import {
  CompactionTask,
  defineExtension,
  GenerationTask,
  hook,
} from "@earendil-works/pi-roam/v1/worker";
import {
  againWhen,
  HarnessPlugins,
  HarnessSettings,
  thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";

import { CompactionCatalog } from "./catalog.ts";
import { CompactionSettingsKind } from "./contract.ts";
import { piRoamContextAutocompactPlugin } from "./plugin.ts";
import { TOKENS_PER_KIB } from "./policy.ts";

export default defineFacet((host) => {
  const catalog = new CompactionCatalog();
  contribute(host, piRoamContextAutocompactPlugin.id("policy"), (self) => {
    self.contribute(HarnessSettings, { compaction: catalog.settings });
    self.contribute(HarnessPlugins, [
      defineExtension({
        name: piRoamContextAutocompactPlugin.id("catalog"),
        hooks: [
          hook(GenerationTask, {
            beforeRequest: (_request, api) => {
              catalog.refresh(api.models.getModels());
              return undefined;
            },
          }),
          hook(CompactionTask, {
            beforeCompact: (_compaction, api) => {
              catalog.refresh(api.models.getModels());
              return undefined;
            },
          }),
        ],
      }),
    ]);
    thingHarness(self, CompactionSettingsKind, (things) => {
      const read = withTicks(things.at(-1)?.ref, "read");
      if (read === undefined) {
        return {};
      }
      catalog.configure({
        softTargetTokens: read.backgroundKiB.value * TOKENS_PER_KIB,
        hardTargetTokens: read.blockingKiB.value * TOKENS_PER_KIB,
      });
      return {
        again: againWhen(
          [read.backgroundKiB, read.blockingKiB],
          (value) => value,
        ),
      };
    });
  });
});
