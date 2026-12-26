// The seeded compaction Settings kind on the server: one atomically validated and written value per Pi.
import {
  contribute,
  type Ctx,
  defineFacet,
  invalid,
  type PiRoamPrincipal,
  ThingsList,
  until,
} from "@earendil-works/pi-roam/v1";
import {
  ServerRuntime,
  Things,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";

import {
  CompactionSettings,
  type CompactionSettingsChange,
  CompactionSettingsKind,
  compactionSettingsProblem,
  DEFAULT_COMPACTION_SETTINGS,
  migrateCompactionSettings,
  normalizeCompactionSettings,
  SETTINGS_NAME,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { piRoamContextAutocompactPlugin } from "./plugin.ts";

const PREVIOUS_SETTINGS_NAME = "Compaction thresholds";

type ServerCtx = Ctx<PiRoamPrincipal>;

const ThresholdsValue = piRoamContextAutocompactPlugin.thingValue(
  CompactionSettingsKind,
  "thresholds",
  {
    version: 2,
    schema: CompactionSettings,
    empty: DEFAULT_COMPACTION_SETTINGS,
    migrate: migrateCompactionSettings,
  },
);

/**
 * Rename only the original seeded label, preserving any customized name.
 * Waits until exactly one matching thing is visible.
 */
export async function renameSettingsThing(ctx: ServerCtx): Promise<boolean> {
  const things = await ctx.get(Things, {});
  const pi = await things.pi({}, ctx);
  const list = await ctx.get(ThingsList, {
    workspace: pi,
    kind: CompactionSettingsKind.name,
    from: "here",
  });
  const { rows } = await until(
    list.list,
    (value) => value.rows.length === 1,
    ctx,
  );
  const row = rows[0]!;
  if (row.name === PREVIOUS_SETTINGS_NAME) {
    await things.rename({ thing: row.thing, name: SETTINGS_NAME }, ctx);
  }
  return true;
}

function problemDetail(problem: string): string {
  switch (problem) {
    case "thresholdOrder":
      return "andornaut.context-autocompact: background must be smaller than blocking";
    case "blankPattern":
      return "andornaut.context-autocompact: model pattern cannot be blank";
    case "patternTooLong":
      return "andornaut.context-autocompact: model pattern is too long";
    case "invalidPattern":
      return "andornaut.context-autocompact: invalid model regular expression";
    case "duplicatePattern":
      return "andornaut.context-autocompact: duplicate model pattern";
    case "tooManyOverrides":
      return "andornaut.context-autocompact: too many model overrides";
    case "thresholdBounds":
      return "andornaut.context-autocompact: threshold outside its bounds";
    default:
      return "andornaut.context-autocompact: invalid compaction settings";
  }
}

/** Complete a candidate against the current value, then validate and normalize it as one write. */
function checked(
  now: CompactionSettings,
  change: CompactionSettingsChange,
): CompactionSettings {
  const candidate = normalizeCompactionSettings({
    backgroundKiB: change.backgroundKiB ?? now.backgroundKiB,
    blockingKiB: change.blockingKiB ?? now.blockingKiB,
    overrides: change.overrides ?? now.overrides,
  });
  const problem = compactionSettingsProblem(candidate);
  if (problem !== undefined) {
    throw invalid("args", problemDetail(problem), {
      message: messages.message(problem),
    });
  }
  return candidate;
}

export default defineFacet((host) => {
  thingServer(host, CompactionSettingsKind, {
    values: [ThresholdsValue],
    accepts: {
      1: {
        methods: {
          configure: {
            args: (old) => old,
            result: (current) => ({
              backgroundKiB: current.backgroundKiB,
              blockingKiB: current.blockingKiB,
            }),
          },
        },
      },
    },
    implement: ({ self, thing }) => {
      const value = ThresholdsValue.at(self, thing);
      const stored = value.value;
      return {
        backgroundKiB: () =>
          self.derive([stored], ([now]) => now.backgroundKiB),
        blockingKiB: () => self.derive([stored], ([now]) => now.blockingKiB),
        overrides: () => self.derive([stored], ([now]) => now.overrides),
        configure: async (change, ctx) => {
          let written = normalizeCompactionSettings(
            DEFAULT_COMPACTION_SETTINGS,
          );
          await value.update((now) => {
            written = checked(now, change);
            return written;
          }, ctx);
          return written;
        },
      };
    },
    making: async ({ input, thing }, ctx) => {
      await ThresholdsValue.start(
        thing,
        checked(DEFAULT_COMPACTION_SETTINGS, input),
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
        await runtime.value.host.root(renameSettingsThing, ctx);
      });
    },
  );
});
