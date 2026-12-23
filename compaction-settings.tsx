// The two threshold fields. Each writes its own value on blur, so another person's edit to the other field is kept.
import { Input, Stack, Text } from "@earendil-works/elanor-react";
import {
  type Access,
  ErrorLine,
  RowNote,
  type ThingSettingsProps,
  useAction,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";

import type { CompactionSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const SETTINGS_READ = ["backgroundKiB", "blockingKiB"] as const;

type Field = "backgroundKiB" | "blockingKiB";
type Edit = Access<typeof CompactionSettingsKind.contract, "edit"> | undefined;

/** The install-wide thresholds, editable where Edit is granted and read-only elsewhere. */
export function CompactionSettingsForm({
  held,
  kept,
  readOnly,
}: ThingSettingsProps<typeof CompactionSettingsKind, typeof SETTINGS_READ>) {
  const { backgroundKiB, blockingKiB } = held.data;
  const edit = readOnly || kept !== null ? undefined : held.can.edit;
  const background = useAction(held);
  const blocking = useAction(held);
  const { t } = useMessages(messages);
  return (
    <Stack gap="small" data-compaction-settings="">
      <RowNote>{t("settingsNote")}</RowNote>
      <ThresholdField
        field="backgroundKiB"
        label={t("backgroundLabel")}
        help={t("backgroundHelp")}
        value={backgroundKiB}
        edit={edit}
        action={background}
      />
      <ThresholdField
        field="blockingKiB"
        label={t("blockingLabel")}
        help={t("blockingHelp")}
        value={blockingKiB}
        edit={edit}
        action={blocking}
      />
    </Stack>
  );
}

/** One numeric KiB field, written on blur with the same draft rules as the tally goal example. */
function ThresholdField({
  action,
  edit,
  field,
  help,
  label,
  value,
}: {
  readonly field: Field;
  readonly label: string;
  readonly help: string;
  readonly value: number;
  readonly edit: Edit;
  readonly action: ReturnType<typeof useAction>;
}) {
  const { t } = useMessages(messages);
  const [draft, setDraft] = useState<string>();
  const save = async () => {
    if (edit === undefined || draft === undefined) {
      return;
    }
    if (draft === String(value) && !action.pending) {
      setDraft(undefined);
      return;
    }
    const sent = draft;
    const change =
      field === "backgroundKiB"
        ? { backgroundKiB: Number(sent) }
        : { blockingKiB: Number(sent) };
    const result = await action.overlap((ctx) => edit.configure(change, ctx));
    if (result.kind === "done") {
      setDraft((now) => (now === sent ? undefined : now));
    }
  };
  return (
    <Stack gap="xxSmall">
      <Text>{label}</Text>
      {edit === undefined ? (
        <Text>{t("thresholdValue", value)}</Text>
      ) : (
        <Input
          data-threshold={field}
          aria-label={label}
          value={draft ?? String(value)}
          inputMode="numeric"
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={save}
        />
      )}
      <RowNote>{help}</RowNote>
      <ErrorLine text={action.error} />
    </Stack>
  );
}
