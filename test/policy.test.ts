import assert from "node:assert/strict";
import { it } from "node:test";

import {
  DEFAULT_KEEP_RECENT_TOKENS,
  DEFAULT_RESERVE_TOKENS,
  HARD_TARGET_TOKENS,
  policyForContext,
  SOFT_TARGET_TOKENS,
} from "../policy.ts";

const LARGE_WINDOW = 1_048_576;

it("targets 512 KiB in the background and 768 KiB at the blocking threshold for large windows", () => {
  const policy = policyForContext(LARGE_WINDOW);
  assert.deepEqual(policy, {
    enabled: true,
    reserveTokens: 262_144,
    keepRecentTokens: 20_000,
    backgroundTokens: 262_144,
  });
  assert.ok(policy);
  const blocking = LARGE_WINDOW - policy.reserveTokens;
  assert.equal(blocking, HARD_TARGET_TOKENS);
  assert.equal(blocking - policy.backgroundTokens, SOFT_TARGET_TOKENS);
});

it("scales thresholds, answer reserve and recent context down for smaller windows", () => {
  const policy = policyForContext(262_144);
  assert.ok(policy);
  const blocking = 262_144 - policy.reserveTokens;
  const soft = blocking - policy.backgroundTokens;
  assert.ok(soft < SOFT_TARGET_TOKENS);
  assert.ok(blocking < HARD_TARGET_TOKENS);
  assert.ok(policy.reserveTokens < DEFAULT_RESERVE_TOKENS);
  assert.ok(policy.keepRecentTokens < DEFAULT_KEEP_RECENT_TOKENS);
  assert.ok(soft > 0 && soft < blocking);
});

it("keeps every threshold integral, ordered and nonnegative across context sizes", () => {
  for (const window of [
    4096,
    8192,
    32_768,
    262_144,
    524_288,
    1_000_000,
    LARGE_WINDOW,
    2_097_152,
  ]) {
    const policy = policyForContext(window);
    assert.ok(policy, `missing policy for ${window}`);
    for (const value of [
      policy.reserveTokens,
      policy.keepRecentTokens,
      policy.backgroundTokens,
    ]) {
      assert.ok(Number.isInteger(value) && value >= 0, `${value} at ${window}`);
    }
    const blocking = window - policy.reserveTokens;
    const soft = blocking - policy.backgroundTokens;
    assert.ok(blocking > 0 && blocking <= window);
    assert.ok(soft >= 0 && soft <= blocking);
    assert.ok(policy.keepRecentTokens > 0 && policy.keepRecentTokens <= window);
  }
});

it("leaves invalid and tiny windows to Durable's defaults", () => {
  for (const window of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0, 4095]) {
    assert.equal(policyForContext(window), undefined);
  }
});

it("uses custom targets while preserving the proportional caps", () => {
  const policy = policyForContext(LARGE_WINDOW, {
    softTargetTokens: 256 * 1024,
    hardTargetTokens: 1024 * 1024,
  });
  assert.deepEqual(policy, {
    enabled: true,
    reserveTokens: 16_384,
    keepRecentTokens: 20_000,
    backgroundTokens: 770_048,
  });
});

it("rejects invalid target pairs", () => {
  for (const thresholds of [
    { softTargetTokens: 0, hardTargetTokens: 768 * 1024 },
    { softTargetTokens: 512 * 1024, hardTargetTokens: 512 * 1024 },
    { softTargetTokens: 768 * 1024, hardTargetTokens: 512 * 1024 },
    { softTargetTokens: Number.NaN, hardTargetTokens: 768 * 1024 },
    {
      softTargetTokens: Number.MAX_SAFE_INTEGER,
      hardTargetTokens: Number.MAX_SAFE_INTEGER + 1,
    },
  ]) {
    assert.equal(policyForContext(LARGE_WINDOW, thresholds), undefined);
  }
});
