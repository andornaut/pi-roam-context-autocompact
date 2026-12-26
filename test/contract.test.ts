import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkValue } from "@earendil-works/pi-roam/v1";

import {
  CompactionSettings,
  CompactionSettingsKind,
  CompactionSettingsKindV1,
  compactionSettingsProblem,
  DEFAULT_COMPACTION_SETTINGS,
  migrateCompactionSettings,
  normalizeCompactionSettings,
} from "../contract.ts";

const valid = (): CompactionSettings => ({
  backgroundKiB: 512,
  blockingKiB: 768,
  overrides: [
    {
      pattern: "  ^Mistral  ",
      enabled: true,
      backgroundKiB: 256,
      blockingKiB: 1024,
    },
  ],
});

describe("the versioned compaction contract", () => {
  it("retains version 1 and evolves the active kind and stored value to version 2", () => {
    assert.equal(CompactionSettingsKindV1.contract.version, 1);
    assert.equal(CompactionSettingsKind.contract.version, 2);
    assert.equal(CompactionSettingsKind.name, CompactionSettingsKindV1.name);
    assert.deepEqual(DEFAULT_COMPACTION_SETTINGS, {
      backgroundKiB: 512,
      blockingKiB: 768,
      overrides: [],
    });
    assert.equal(checkValue(CompactionSettings, valid()), undefined);
  });

  it("migrates a version 1 pair without resetting its values", () => {
    assert.deepEqual(
      migrateCompactionSettings({ backgroundKiB: 256, blockingKiB: 1024 }, 1),
      { backgroundKiB: 256, blockingKiB: 1024, overrides: [] },
    );
    assert.deepEqual(
      migrateCompactionSettings({}, 1),
      DEFAULT_COMPACTION_SETTINGS,
    );
    assert.deepEqual(
      migrateCompactionSettings({ backgroundKiB: 768, blockingKiB: 512 }, 1),
      DEFAULT_COMPACTION_SETTINGS,
    );
    assert.throws(() => migrateCompactionSettings(valid(), 2), RangeError);
  });

  it("trims patterns and rejects blank, invalid, overlong and duplicate normalized patterns", () => {
    assert.deepEqual(normalizeCompactionSettings(valid()).overrides[0], {
      pattern: "^Mistral",
      enabled: true,
      backgroundKiB: 256,
      blockingKiB: 1024,
    });
    const cases: [CompactionSettings, string][] = [
      [
        {
          ...valid(),
          overrides: [{ ...valid().overrides[0]!, pattern: "   " }],
        },
        "blankPattern",
      ],
      [
        {
          ...valid(),
          overrides: [{ ...valid().overrides[0]!, pattern: "[[" }],
        },
        "invalidPattern",
      ],
      [
        {
          ...valid(),
          overrides: [{ ...valid().overrides[0]!, pattern: "x".repeat(501) }],
        },
        "patternTooLong",
      ],
      [
        {
          ...valid(),
          overrides: [
            { ...valid().overrides[0]!, pattern: " same " },
            { ...valid().overrides[0]!, pattern: "same" },
          ],
        },
        "duplicatePattern",
      ],
    ];
    for (const [candidate, problem] of cases) {
      assert.equal(compactionSettingsProblem(candidate), problem);
    }
  });

  it("validates both threshold pairs and the override limit on the complete candidate", () => {
    assert.equal(
      compactionSettingsProblem({
        ...valid(),
        backgroundKiB: 768,
        blockingKiB: 512,
      }),
      "thresholdOrder",
    );
    assert.equal(
      compactionSettingsProblem({
        ...valid(),
        overrides: [
          { ...valid().overrides[0]!, backgroundKiB: 1024, blockingKiB: 512 },
        ],
      }),
      "thresholdOrder",
    );
    assert.equal(
      compactionSettingsProblem({
        ...valid(),
        overrides: Array.from({ length: 101 }, (_, index) => ({
          pattern: `^model-${index}$`,
          enabled: true,
          backgroundKiB: 256,
          blockingKiB: 1024,
        })),
      }),
      "tooManyOverrides",
    );
    assert.equal(
      compactionSettingsProblem({ ...valid(), backgroundKiB: 1.5 }),
      "thresholdBounds",
    );
  });
});
