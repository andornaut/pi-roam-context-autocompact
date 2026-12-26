// The advisory compaction policy on a session's worker. Durable reads the settings' modelOverrides getter at every
// policy resolution; generation and compaction hooks keep its runtime catalog current without storing model content.

import { contribute, defineFacet, withTicks } from "@earendil-works/pi-roam/v1";
import {
  type Api,
  CompactionTask,
  defineExtension,
  GenerationTask,
  hook,
  type HookApi,
  type Model,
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
  const refreshCatalog = (_input: unknown, api: HookApi) => {
    const models: Model<Api>[] = [];
    const failedProviders = new Set<string>();
    // Aggregate Models.getModels() hides thrown provider reads. Read each provider directly so only failed providers
    // keep their previous entries.
    for (const provider of api.models.getProviders()) {
      try {
        models.push(...provider.getModels());
      } catch {
        failedProviders.add(provider.id);
      }
    }
    catalog.refresh(models, failedProviders);
    return undefined;
  };
  contribute(host, piRoamContextAutocompactPlugin.id("policy"), (self) => {
    self.contribute(HarnessSettings, { compaction: catalog.settings });
    self.contribute(HarnessPlugins, [
      defineExtension({
        name: piRoamContextAutocompactPlugin.id("catalog"),
        hooks: [
          hook(GenerationTask, {
            beforeRequest: (request, api) => refreshCatalog(request, api),
          }),
          hook(CompactionTask, {
            beforeCompact: (compaction, api) => refreshCatalog(compaction, api),
          }),
        ],
      }),
    ]);
    thingHarness(self, CompactionSettingsKind, (things) => {
      const read = withTicks(things.at(-1)?.ref, "read");
      if (read === undefined) {
        return {};
      }
      catalog.configure(
        {
          backgroundTargetTokens: read.backgroundKiB.value * TOKENS_PER_KIB,
          blockingTargetTokens: read.blockingKiB.value * TOKENS_PER_KIB,
        },
        read.overrides.value.map((override) => ({
          pattern: override.pattern,
          enabled: override.enabled,
          backgroundTargetTokens: override.backgroundKiB * TOKENS_PER_KIB,
          blockingTargetTokens: override.blockingKiB * TOKENS_PER_KIB,
        })),
      );
      return {
        again: againWhen<unknown, unknown>(
          [read.backgroundKiB, read.blockingKiB, read.overrides],
          (value) => value,
        ),
      };
    });
  });
});
