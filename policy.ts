// Pure advisory compaction thresholds. The stateful runtime catalog and its settings live in catalog.ts.

import type { CompactionPolicy } from "@earendil-works/pi-roam/v1/worker";

/** Background compaction's default target for large context windows (512 KiB). */
export const BACKGROUND_TARGET_TOKENS = 512 * 1024;
/** The default blocking threshold for large context windows (768 KiB). */
export const BLOCKING_TARGET_TOKENS = 768 * 1024;
/** Durable's default answer reserve, also the cap for large windows. */
export const DEFAULT_RESERVE_TOKENS = 16_384;
/** Durable's default recent context to keep verbatim, also the cap for large windows. */
export const DEFAULT_KEEP_RECENT_TOKENS = 20_000;
/** Durable's default distance between background and blocking compaction. */
export const DEFAULT_BACKGROUND_TOKENS = 32_768;
/** Below this, the model keeps Durable's defaults rather than receiving a custom policy. */
export const MIN_CONTEXT_WINDOW = 4096;
/** Tokens in the KiB unit used by the Settings form. */
export const TOKENS_PER_KIB = 1024;

const SMALL_CONTEXT_BACKGROUND_RATIO = 0.7;
const CONTEXT_FRACTION = 0.05;
const MIN_ANSWER_RESERVE = 1024;
const MIN_KEEP_RECENT = 1024;

/** The two user-editable targets, in tokens. */
export type PolicyThresholds = {
  readonly backgroundTargetTokens: number;
  readonly blockingTargetTokens: number;
};

/** The policy's original targets, preserved when a user has not changed Settings. */
export const DEFAULT_THRESHOLDS: Readonly<PolicyThresholds> = Object.freeze({
  backgroundTargetTokens: BACKGROUND_TARGET_TOKENS,
  blockingTargetTokens: BLOCKING_TARGET_TOKENS,
});

/** Whether a pair can provide distinct background and blocking thresholds. */
export function validThresholds(thresholds: PolicyThresholds): boolean {
  return (
    Number.isSafeInteger(thresholds.backgroundTargetTokens) &&
    Number.isSafeInteger(thresholds.blockingTargetTokens) &&
    thresholds.backgroundTargetTokens > 0 &&
    thresholds.blockingTargetTokens > thresholds.backgroundTargetTokens
  );
}

/**
 * One model's advisory policy. Large windows target 512 KiB in the background and 768 KiB at the blocking threshold by
 * default. Smaller windows scale both targets down, and their answer reserve and recent context scale too. Invalid or
 * tiny windows and invalid target pairs return `undefined`, leaving Durable's defaults in force.
 */
export function policyForContext(
  contextWindow: number,
  thresholds: PolicyThresholds = DEFAULT_THRESHOLDS,
): CompactionPolicy | undefined {
  if (!Number.isFinite(contextWindow) || !validThresholds(thresholds)) {
    return undefined;
  }
  const window = Math.floor(contextWindow);
  if (window < MIN_CONTEXT_WINDOW) {
    return undefined;
  }

  const fraction = Math.floor(window * CONTEXT_FRACTION);
  const answerReserve = Math.min(
    DEFAULT_RESERVE_TOKENS,
    Math.max(MIN_ANSWER_RESERVE, fraction),
  );
  const blocking = Math.min(
    thresholds.blockingTargetTokens,
    window - answerReserve,
  );
  const background = Math.min(
    thresholds.backgroundTargetTokens,
    Math.floor(window * SMALL_CONTEXT_BACKGROUND_RATIO),
    blocking,
  );
  const keepRecent = Math.min(
    DEFAULT_KEEP_RECENT_TOKENS,
    Math.max(MIN_KEEP_RECENT, fraction),
  );

  return {
    enabled: true,
    reserveTokens: Math.max(0, window - blocking),
    keepRecentTokens: keepRecent,
    backgroundTokens: Math.max(0, blocking - background),
  };
}
