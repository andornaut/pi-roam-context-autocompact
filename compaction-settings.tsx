// The installation-wide compaction form. Text stays as raw draft text until blur; switches, Add and Remove commit
// immediately. Every write validates and replaces one complete normalized settings value atomically.

import {
  Button,
  Field,
  Fieldset,
  Heading,
  Input,
  Separator,
  Stack,
  Switch,
} from "@earendil-works/elanor-react";
import {
  type Access,
  AddIcon,
  DeleteIcon,
  ErrorLine,
  RowNote,
  type ThingSettingsProps,
  useAction,
  useMessages,
  ViewAgendaIcon,
} from "@earendil-works/pi-roam/v1/web";
import { Fragment, type ReactNode, useId, useRef, useState } from "react";

import {
  type CompactionSettings,
  type CompactionSettingsKind,
  compactionSettingsProblem,
  MAX_OVERRIDES,
  normalizeCompactionSettings,
} from "./contract.ts";
import { messages } from "./messages.ts";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const SETTINGS_READ = [
  "backgroundKiB",
  "blockingKiB",
  "overrides",
] as const;

type DraftOverride = {
  readonly pattern: string;
  readonly enabled: boolean;
  readonly backgroundKiB: string;
  readonly blockingKiB: string;
};

type Draft = {
  readonly backgroundKiB: string;
  readonly blockingKiB: string;
  readonly overrides: readonly DraftOverride[];
};

type AddDraft = {
  readonly pattern: string;
  readonly backgroundKiB: string;
  readonly blockingKiB: string;
};

type Edit = Access<typeof CompactionSettingsKind.contract, "edit"> | undefined;

const FULL_WIDTH = { width: "100%" } as const;

function draftOf(settings: CompactionSettings): Draft {
  return {
    backgroundKiB: String(settings.backgroundKiB),
    blockingKiB: String(settings.blockingKiB),
    overrides: settings.overrides.map((override) => ({
      pattern: override.pattern,
      enabled: override.enabled,
      backgroundKiB: String(override.backgroundKiB),
      blockingKiB: String(override.blockingKiB),
    })),
  };
}

function addDraftOf(settings: CompactionSettings): AddDraft {
  return {
    pattern: "",
    backgroundKiB: String(settings.backgroundKiB),
    blockingKiB: String(settings.blockingKiB),
  };
}

function normalizedCandidate(candidate: Draft): CompactionSettings {
  return normalizeCompactionSettings({
    backgroundKiB: Number(candidate.backgroundKiB),
    blockingKiB: Number(candidate.blockingKiB),
    overrides: candidate.overrides.map((override) => ({
      ...override,
      backgroundKiB: Number(override.backgroundKiB),
      blockingKiB: Number(override.blockingKiB),
    })),
  });
}

function sameOverride(left: DraftOverride, right: DraftOverride): boolean {
  return (
    left.pattern === right.pattern &&
    left.enabled === right.enabled &&
    left.backgroundKiB === right.backgroundKiB &&
    left.blockingKiB === right.blockingKiB
  );
}

/** Compare raw drafts so a whitespace-only edit still commits its normalized representation. */
function sameDraft(left: Draft, right: Draft): boolean {
  return (
    left.backgroundKiB === right.backgroundKiB &&
    left.blockingKiB === right.blockingKiB &&
    left.overrides.length === right.overrides.length &&
    left.overrides.every((override, index) => {
      const other = right.overrides[index];
      return other !== undefined && sameOverride(override, other);
    })
  );
}

/** Row keys ignore editable fields so typing cannot remount an input; occurrences distinguish repeated rules. */
function keyedOverrides(entries: readonly DraftOverride[]) {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const group = "model";
    const occurrence = seen.get(group) ?? 0;
    seen.set(group, occurrence + 1);
    return { entry, key: `${group}:${occurrence}` };
  });
}

/** One labeled text control with an explicit description relationship and raw-value editing. */
function TextField({
  data,
  description,
  inputMode,
  label,
  onBlur,
  onChange,
  placeholder,
  readOnly,
  value,
}: {
  readonly data: Readonly<
    Record<`data-${string}`, string | number | undefined>
  >;
  readonly description: string;
  readonly inputMode?: "numeric" | "text";
  readonly label: string;
  readonly onBlur: () => void;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
  readonly readOnly: boolean;
  readonly value: string;
}) {
  const id = useId();
  const descriptionId = `${id}-description`;
  return (
    <Field.Root>
      <Field.Label htmlFor={id}>{label}</Field.Label>
      <Input
        id={id}
        aria-describedby={descriptionId}
        aria-label={label}
        autoCapitalize="none"
        inputMode={inputMode}
        onBlur={onBlur}
        onChange={(event) => onChange(event.currentTarget.value)}
        placeholder={placeholder}
        readOnly={readOnly}
        spellCheck={false}
        style={FULL_WIDTH}
        value={value}
        {...data}
      />
      <Field.Description id={descriptionId}>{description}</Field.Description>
    </Field.Root>
  );
}

/** One override's enable switch and optional action, committed on change rather than on blur. */
function EnableSwitch({
  action,
  checked,
  data,
  disabled,
  onChange,
}: {
  readonly action?: ReactNode;
  readonly checked: boolean;
  readonly data: Readonly<Record<`data-${string}`, string | undefined>>;
  readonly disabled: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const { t } = useMessages(messages);
  const id = useId();
  const labelId = `${id}-label`;
  return (
    <Field.Root>
      <Stack
        direction="row"
        gap="small"
        align="center"
        data-override-actions=""
      >
        <Switch.Root
          id={id}
          aria-labelledby={labelId}
          checked={checked}
          data-commit-immediately=""
          disabled={disabled}
          onCheckedChange={onChange}
          {...data}
        >
          <Switch.Thumb />
        </Switch.Root>
        <Field.Label id={labelId} htmlFor={id}>
          {t("enabledLabel")}
        </Field.Label>
        {action}
      </Stack>
      <Field.Description>{t("enabledHelp")}</Field.Description>
    </Field.Root>
  );
}

/** One complete override field set, with its Remove control below the fields. */
function OverrideFieldset({
  entry,
  index,
  locked,
  onBackground,
  onBlocking,
  onBlur,
  onEnabled,
  onPattern,
  onRemove,
}: {
  readonly entry: DraftOverride;
  readonly index: number;
  readonly locked: boolean;
  readonly onBackground: (value: string) => void;
  readonly onBlocking: (value: string) => void;
  readonly onBlur: () => void;
  readonly onEnabled: (checked: boolean) => void;
  readonly onPattern: (value: string) => void;
  readonly onRemove: () => void;
}) {
  const { t } = useMessages(messages);
  const id = useId();
  const labelId = `${id}-label`;
  return (
    <Fieldset.Root data-override-index={index}>
      <Stack gap="small" align="stretch">
        <Stack
          direction="row"
          gap="auto"
          align="center"
          data-override-header=""
        >
          <Fieldset.Legend id={labelId}>
            <Heading level={4} size={6} data-override-title={index}>
              {t("overrideLegend", index + 1)}
            </Heading>
          </Fieldset.Legend>
        </Stack>
        <TextField
          data={{ "data-override-pattern": index }}
          description={t("modelRegexDescription")}
          label={t("modelRegexLabel")}
          onBlur={onBlur}
          onChange={onPattern}
          placeholder={t("modelRegexPlaceholder")}
          readOnly={locked}
          value={entry.pattern}
        />
        <TextField
          data={{ "data-override-background": index }}
          description={t("backgroundHelp")}
          inputMode="numeric"
          label={t("overrideBackgroundLabel")}
          onBlur={onBlur}
          onChange={onBackground}
          readOnly={locked}
          value={entry.backgroundKiB}
        />
        <TextField
          data={{ "data-override-blocking": index }}
          description={t("blockingHelp")}
          inputMode="numeric"
          label={t("overrideBlockingLabel")}
          onBlur={onBlur}
          onChange={onBlocking}
          readOnly={locked}
          value={entry.blockingKiB}
        />
        <EnableSwitch
          action={
            <div>
              <Button
                type="button"
                aria-label={t("removeOverrideAt", index + 1)}
                data-commit-immediately=""
                data-remove-override={index}
                disabled={locked}
                iconStart={<DeleteIcon />}
                onClick={onRemove}
                hierarchy="tertiary"
              >
                {t("removeOverride")}
              </Button>
            </div>
          }
          checked={entry.enabled}
          data={{ "data-override-enabled": String(index) }}
          disabled={locked}
          onChange={onEnabled}
        />
      </Stack>
    </Fieldset.Root>
  );
}

/** The Pi's default thresholds and ordered model overrides, edited as one atomic draft. */
export function CompactionSettingsForm({
  held,
  kept,
  readOnly,
}: ThingSettingsProps<typeof CompactionSettingsKind, typeof SETTINGS_READ>) {
  const stored: CompactionSettings = {
    backgroundKiB: held.data.backgroundKiB,
    blockingKiB: held.data.blockingKiB,
    overrides: held.data.overrides,
  };
  const edit: Edit = readOnly || kept !== null ? undefined : held.can.edit;
  const [editedDraft, setEditedDraft] = useState<Draft | null>(null);
  const [addDraft, setAddDraft] = useState<AddDraft>(() => addDraftOf(stored));
  const [validation, setValidation] = useState<string>();
  const action = useAction(held);
  const pendingRef = useRef(false);
  const pointerActionRef = useRef(false);
  const { t } = useMessages(messages);
  const draft = editedDraft ?? draftOf(stored);
  const rows = keyedOverrides(draft.overrides);
  const locked = action.pending || edit === undefined;

  const editDraft = (next: Draft) => {
    if (pendingRef.current || action.pending) {
      return;
    }
    setEditedDraft(next);
    setValidation(undefined);
  };
  const replacement = (at: number, entry: DraftOverride): Draft => ({
    ...draft,
    overrides: draft.overrides.map((current, index) =>
      index === at ? entry : current,
    ),
  });
  const update = (at: number, entry: DraftOverride) =>
    editDraft(replacement(at, entry));

  /** Validate and write the complete candidate. Add and Remove do not apply their local change early. */
  const commit = (
    candidate: Draft,
    local: Draft | null,
    sentAdd?: AddDraft,
  ) => {
    if (edit === undefined || pendingRef.current || action.pending) {
      return;
    }
    const settings = normalizedCandidate(candidate);
    const problem = compactionSettingsProblem(settings);
    if (problem !== undefined) {
      setValidation(t(problem));
      return;
    }
    if (sentAdd === undefined && sameDraft(candidate, draftOf(stored))) {
      setEditedDraft((current) => (current === local ? null : current));
      setValidation(undefined);
      return;
    }
    setValidation(undefined);
    pendingRef.current = true;
    void action
      .run((ctx) => edit.configure(settings, ctx))
      .then((result) => {
        pendingRef.current = false;
        if (result.kind !== "done") {
          return;
        }
        setEditedDraft((current) => (current === local ? null : current));
        if (sentAdd !== undefined) {
          setAddDraft((current) =>
            current === sentAdd ? addDraftOf(settings) : current,
          );
        }
        setValidation(undefined);
      });
  };

  const change = (next: Draft) => {
    if (pendingRef.current || action.pending) {
      return;
    }
    editDraft(next);
    commit(next, next);
  };
  const updateAdd = (next: Partial<AddDraft>) => {
    if (pendingRef.current || action.pending) {
      return;
    }
    setAddDraft((current) => ({ ...current, ...next }));
    setValidation(undefined);
  };
  const submitAdd = () => {
    const entry: DraftOverride = { ...addDraft, enabled: true };
    commit(
      { ...draft, overrides: [...draft.overrides, entry] },
      editedDraft,
      addDraft,
    );
  };
  const removeAt = (at: number) =>
    commit(
      {
        ...draft,
        overrides: draft.overrides.filter((_, index) => index !== at),
      },
      editedDraft,
    );
  const commitOnBlur = () => {
    if (pointerActionRef.current) {
      pointerActionRef.current = false;
      return;
    }
    commit(draft, editedDraft);
  };

  return (
    <Stack
      gap="large"
      align="stretch"
      data-compaction-settings=""
      inert={edit === undefined}
      onKeyDownCapture={() => {
        pointerActionRef.current = false;
      }}
      onPointerCancel={() => {
        pointerActionRef.current = false;
      }}
      onPointerDownCapture={(event) => {
        const target = event.target;
        pointerActionRef.current =
          target instanceof Element &&
          target.closest("[data-commit-immediately]") !== null;
      }}
      onPointerUpCapture={() => {
        pointerActionRef.current = false;
      }}
    >
      <RowNote>{t("settingsNote")}</RowNote>
      {edit === undefined ? (
        <RowNote>
          {t(kept !== null ? "configKeptReadOnlyNote" : "readOnlyNote")}
        </RowNote>
      ) : null}
      <Fieldset.Root data-compaction-thresholds-section="">
        <Stack gap="large" align="stretch">
          <Fieldset.Legend>
            <Stack direction="row" gap="xSmall" align="center">
              <ViewAgendaIcon data-compaction-title-icon="" />
              <Heading level={3} size={5} data-compaction-title="">
                {t("thresholdsLegend")}
              </Heading>
            </Stack>
          </Fieldset.Legend>
          <Fieldset.Root data-default-thresholds="">
            <Stack gap="small" align="stretch">
              <Fieldset.Legend>
                <Heading level={4} size={6} data-default-thresholds-title="">
                  {t("defaultThresholdsLegend")}
                </Heading>
              </Fieldset.Legend>
              <TextField
                data={{ "data-threshold": "backgroundKiB" }}
                description={t("backgroundHelp")}
                inputMode="numeric"
                label={t("backgroundLabel")}
                onBlur={commitOnBlur}
                onChange={(backgroundKiB) =>
                  editDraft({ ...draft, backgroundKiB })
                }
                readOnly={locked}
                value={draft.backgroundKiB}
              />
              <TextField
                data={{ "data-threshold": "blockingKiB" }}
                description={t("blockingHelp")}
                inputMode="numeric"
                label={t("blockingLabel")}
                onBlur={commitOnBlur}
                onChange={(blockingKiB) => editDraft({ ...draft, blockingKiB })}
                readOnly={locked}
                value={draft.blockingKiB}
              />
            </Stack>
          </Fieldset.Root>
          {rows.map(({ entry, key }, index) => (
            <Fragment key={key}>
              <Separator data-override-separator="" />
              <OverrideFieldset
                entry={entry}
                index={index}
                locked={locked}
                onBackground={(backgroundKiB) =>
                  update(index, { ...entry, backgroundKiB })
                }
                onBlocking={(blockingKiB) =>
                  update(index, { ...entry, blockingKiB })
                }
                onBlur={commitOnBlur}
                onEnabled={(enabled) =>
                  change(replacement(index, { ...entry, enabled }))
                }
                onPattern={(pattern) => update(index, { ...entry, pattern })}
                onRemove={() => removeAt(index)}
              />
            </Fragment>
          ))}
        </Stack>
      </Fieldset.Root>
      <Separator data-add-override-separator="" />
      <Fieldset.Root data-add-override-section="">
        <Stack gap="medium" align="stretch">
          <Fieldset.Legend>
            <Stack direction="row" gap="xSmall" align="center">
              <AddIcon data-add-override-title-icon="" />
              <Heading level={3} size={5} data-add-override-title="">
                {t("addOverrideTitle")}
              </Heading>
            </Stack>
          </Fieldset.Legend>
          <RowNote>{t("addOverrideDescription")}</RowNote>
          <form
            data-add-override-form=""
            onSubmit={(event) => {
              event.preventDefault();
              submitAdd();
            }}
          >
            <Stack gap="medium" align="stretch">
              <TextField
                data={{ "data-add-override-pattern": "" }}
                description={t("modelRegexDescription")}
                label={t("modelRegexLabel")}
                onBlur={commitOnBlur}
                onChange={(pattern) => updateAdd({ pattern })}
                placeholder={t("modelRegexPlaceholder")}
                readOnly={locked}
                value={addDraft.pattern}
              />
              <TextField
                data={{ "data-add-override-background": "" }}
                description={t("backgroundHelp")}
                inputMode="numeric"
                label={t("addBackgroundLabel")}
                onBlur={commitOnBlur}
                onChange={(backgroundKiB) => updateAdd({ backgroundKiB })}
                readOnly={locked}
                value={addDraft.backgroundKiB}
              />
              <TextField
                data={{ "data-add-override-blocking": "" }}
                description={t("blockingHelp")}
                inputMode="numeric"
                label={t("addBlockingLabel")}
                onBlur={commitOnBlur}
                onChange={(blockingKiB) => updateAdd({ blockingKiB })}
                readOnly={locked}
                value={addDraft.blockingKiB}
              />
              <Stack direction="row" gap="small">
                <Button
                  type="submit"
                  data-commit-immediately=""
                  data-add-override=""
                  disabled={locked || draft.overrides.length >= MAX_OVERRIDES}
                  iconStart={<AddIcon />}
                >
                  {t("addOverride")}
                </Button>
              </Stack>
            </Stack>
          </form>
        </Stack>
      </Fieldset.Root>
      <ErrorLine text={validation ?? action.error} />
    </Stack>
  );
}
