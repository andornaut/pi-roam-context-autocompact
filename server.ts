// The seeded compaction Settings kind on the server: one atomically written pair of KiB values per Pi.
import {
  contribute,
  type Ctx,
  defineFacet,
  invalid,
  type PiRoamPrincipal,
  sleep,
  ThingsList,
} from "@earendil-works/pi-roam/v1";
import {
  ServerRuntime,
  Things,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";

import {
  CompactionSettingsKind,
  CompactionThresholds,
  SETTINGS_NAME,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { piRoamContextAutocompactPlugin } from "./plugin.ts";
import {
  HARD_TARGET_TOKENS,
  SOFT_TARGET_TOKENS,
  TOKENS_PER_KIB,
} from "./policy.ts";

const PREVIOUS_SETTINGS_NAME = "Compaction thresholds";
const RETRY_MS = 60_000;

type ServerCtx = Ctx<PiRoamPrincipal>;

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

/**
 * Rename only the original seeded label, preserving any customized name.
 * False retries when no singleton is visible.
 */
export async function renameSettingsThing(ctx: ServerCtx): Promise<boolean> {
  const things = await ctx.get(Things, {});
  const pi = await things.pi({}, ctx);
  const list = await ctx.get(ThingsList, {
    workspace: pi,
    kind: CompactionSettingsKind.name,
    from: "here",
  });
  const watching = await list.list.watch(ctx);
  const { rows } = watching.value;
  await watching.stop();
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined) {
    return false;
  }
  if (row.name === PREVIOUS_SETTINGS_NAME) {
    await things.rename({ thing: row.thing, name: SETTINGS_NAME }, ctx);
  }
  return true;
}

function checked(
  backgroundKiB: number,
  blockingKiB: number,
): CompactionThresholds {
  if (backgroundKiB >= blockingKiB) {
    throw invalid(
      "args",
      "andornaut.context-autocompact: background must be smaller than blocking",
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

  contribute(
    host,
    piRoamContextAutocompactPlugin.id("settings-name"),
    (self) => {
      const runtime = self.registry(ServerRuntime);
      self.onLive(async (ctx) => {
        while (ctx.abortSignal?.aborted !== true) {
          // eslint-disable-next-line no-await-in-loop -- each pass checks for the seeded thing
          if (await runtime.value.host.root(renameSettingsThing, ctx)) {
            return;
          }
          // eslint-disable-next-line no-await-in-loop -- each retry waits for the seeded thing to become visible
          await sleep(RETRY_MS, ctx);
        }
      });
    },
  );
});
