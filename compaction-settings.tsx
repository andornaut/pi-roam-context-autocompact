// The two threshold fields. Each writes its own value on blur, so another person's edit to the other field is kept.
import {
  Field,
  Fieldset,
  Input,
  Stack,
  Text,
} from "@earendil-works/elanor-react";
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

type FieldName = "backgroundKiB" | "blockingKiB";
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
      <Fieldset.Root>
        <Fieldset.Legend>{t("thresholdsLegend")}</Fieldset.Legend>
        <Stack gap="small">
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
      </Fieldset.Root>
    </Stack>
  );
}

/** One numeric KiB field, written on blur and read-only during its own write. */
function ThresholdField({
  action,
  edit,
  field,
  help,
  label,
  value,
}: {
  readonly field: FieldName;
  readonly label: string;
  readonly help: string;
  readonly value: number;
  readonly edit: Edit;
  readonly action: ReturnType<typeof useAction>;
}) {
  const { t } = useMessages(messages);
  const [draft, setDraft] = useState<string>();
  const save = async () => {
    if (edit === undefined || draft === undefined || action.pending) {
      return;
    }
    if (draft === String(value)) {
      setDraft(undefined);
      return;
    }
    const sent = draft;
    const change =
      field === "backgroundKiB"
        ? { backgroundKiB: Number(sent) }
        : { blockingKiB: Number(sent) };
    const result = await action.run((ctx) => edit.configure(change, ctx));
    if (result.kind === "done") {
      setDraft((now) => (now === sent ? undefined : now));
    }
  };
  return (
    <Field.Root invalid={action.error !== undefined}>
      <Field.Label>{label}</Field.Label>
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
          readOnly={action.pending}
        />
      )}
      <Field.Description>{help}</Field.Description>
      <ErrorLine text={action.error} />
    </Field.Root>
  );
}
