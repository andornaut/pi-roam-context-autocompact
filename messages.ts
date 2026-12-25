// Text shown by the compaction Settings kind and its form.
import { piRoamContextAutocompactPlugin } from "./plugin.ts";

export const messages = piRoamContextAutocompactPlugin.messages({
  en: {
    kindTitle: "Context autocompact",
    tickRead: "Read compaction thresholds",
    tickEdit: "Edit compaction thresholds",
    thresholdsLegend: "Compaction thresholds",
    settingsNote:
      "Choose when Pi Roam compacts older context. Values are in KiB " +
      "(1 KiB = 1,024 tokens) and are advisory estimates, not exact provider counts. " +
      "The background compaction target must be smaller than the blocking safety threshold.",
    backgroundLabel: "Background compaction target (KiB)",
    backgroundHelp:
      "Start background compaction above this estimated context size. Default: 512 KiB.",
    blockingLabel: "Blocking safety threshold (KiB)",
    blockingHelp:
      "Wait for compaction above this estimated context size before the next request. Default: 768 KiB.",
    thresholdOrder:
      "Background target must be smaller than the blocking safety threshold.",
    thresholdValue: (value: number) => `${value} KiB`,
  },
});
