// Text shown by the compaction Settings kind and its form.
import { piRoamContextAutocompactPlugin } from "./plugin.ts";

export const messages = piRoamContextAutocompactPlugin.messages({
  en: {
    kindTitle: "Context autocompact",
    tickRead: "Read compaction thresholds",
    tickEdit: "Edit compaction thresholds",
    thresholdsLegend: "Compaction thresholds",
    defaultThresholdsLegend: "Default thresholds",
    overrideLegend: (index: number) => `Model override ${index}`,
    settingsNote:
      "Choose when Pi Roam compacts older context. Values are in KiB " +
      "(1 KiB = 1,024 tokens) and are advisory estimates, not exact provider counts. " +
      "The background compaction target must be smaller than the blocking safety threshold. " +
      "The first matching enabled model override wins; other models use the default pair.",
    readOnlyNote: "Read-only here. Edit at the Pi-root Settings thing.",
    configKeptReadOnlyNote:
      "Read-only here. These thresholds come from configuration; edit the configuration to change them.",
    backgroundLabel: "Background compaction target (KiB)",
    backgroundHelp:
      "Start background compaction above this estimated context size. Default: 512 KiB.",
    blockingLabel: "Blocking safety threshold (KiB)",
    blockingHelp:
      "Wait for compaction above this estimated context size before the next request. Default: 768 KiB.",
    overrideBackgroundLabel: "Override background compaction target (KiB)",
    overrideBlockingLabel: "Override blocking safety threshold (KiB)",
    modelRegexLabel: "Model regex",
    modelRegexDescription:
      "Matches model IDs or display names, case-insensitively. List order decides precedence.",
    modelRegexPlaceholder: "^mistral[- ]5\\b",
    enabledLabel: "Enable this model override",
    enabledHelp: "Disabled overrides stay in the list but do not match models.",
    removeOverride: "Remove",
    removeOverrideAt: (index: number) => `Remove model override ${index}`,
    addOverrideTitle: "Add model override",
    addOverrideDescription:
      "Append an enabled override. The first matching enabled override in list order wins.",
    addOverride: "Add model override",
    addBackgroundLabel: "New override background target (KiB)",
    addBlockingLabel: "New override blocking threshold (KiB)",
    thresholdOrder:
      "Background target must be smaller than the blocking safety threshold.",
    thresholdBounds:
      "Thresholds must be whole numbers from 1 through 1,048,576 KiB.",
    thresholdValue: (value: number) => `${value} KiB`,
    invalidSettings: "Enter a complete valid compaction settings value.",
    tooManyOverrides: "The model override list cannot exceed 100 entries.",
    blankPattern: "Model regex cannot be blank.",
    patternTooLong: "Model regex must be 500 characters or fewer.",
    invalidPattern: "Enter a valid JavaScript regular expression.",
    duplicatePattern: "That normalized model regex is already in the list.",
  },
});
