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
import {
  type SessionModelsHold,
  useSessionModels,
} from "@earendil-works/pi-roam/v1/web/providers";
import {
  type FocusEvent,
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  type CompactionSettings,
  type CompactionSettingsKind,
  compactionSettingsProblem,
  MAX_OVERRIDES,
  normalizeCompactionSettings,
} from "./contract.ts";
import { messages } from "./messages.ts";
import {
  type CatalogOverride,
  groupModelMatches,
  type OverrideMatches,
  previewModelMatches,
} from "./model-matching.ts";
import { TOKENS_PER_KIB } from "./policy.ts";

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

type OfferedModel = {
  readonly accountName: string;
  readonly contextWindow: number;
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly providerName: string;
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
const PREVIEW_DEBOUNCE_MS = 200;
const PREVIEW_LIST_LIMIT = 10;
const MATCH_STATE_COLORS = {
  applied: "var(--semantic-color-text-positive)",
  "not-applied": "var(--semantic-color-text-secondary)",
  shadowed: "var(--semantic-color-text-warning)",
} as const;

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

function catalogOverrides(
  overrides: readonly DraftOverride[],
): CatalogOverride[] {
  return overrides.map((override) => ({
    pattern: override.pattern,
    enabled: override.enabled,
    backgroundTargetTokens: Number(override.backgroundKiB) * TOKENS_PER_KIB,
    blockingTargetTokens: Number(override.blockingKiB) * TOKENS_PER_KIB,
  }));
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

/** Settle pattern edits briefly, while enable, threshold and row-structure changes stay immediate. */
function usePreviewOverrides(overrides: readonly DraftOverride[]) {
  const patternKey = JSON.stringify(overrides.map(({ pattern }) => pattern));
  const structureKey = JSON.stringify(
    overrides.map(({ backgroundKiB, blockingKiB, enabled }) => ({
      enabled,
      backgroundKiB,
      blockingKiB,
    })),
  );
  const latest = useRef({ patternKey, structureKey, overrides });
  useEffect(() => {
    latest.current = { patternKey, structureKey, overrides };
  }, [patternKey, structureKey, overrides]);
  const [settled, setSettled] = useState(() => ({
    patternKey,
    structureKey,
    patterns: overrides.map(({ pattern }) => pattern),
  }));
  useEffect(() => {
    if (
      settled.patternKey === patternKey &&
      settled.structureKey === structureKey
    ) {
      return undefined;
    }
    const structureChanged = settled.structureKey !== structureKey;
    const timer = setTimeout(
      () => {
        const current = latest.current;
        setSettled({
          patternKey: current.patternKey,
          structureKey: current.structureKey,
          patterns: current.overrides.map(({ pattern }) => pattern),
        });
      },
      structureChanged ? 0 : PREVIEW_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [patternKey, structureKey, settled]);
  const settling =
    settled.patternKey !== patternKey && settled.structureKey === structureKey;
  const preview = useMemo(
    () =>
      settling
        ? overrides.map((override, index) => ({
            ...override,
            pattern: settled.patterns[index] ?? override.pattern,
          }))
        : overrides,
    [overrides, settled.patterns, settling],
  );
  return {
    overrides: preview,
    refresh: () =>
      setSettled({
        patternKey,
        structureKey,
        patterns: overrides.map(({ pattern }) => pattern),
      }),
    settling,
  };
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
  readonly onBlur: (event: FocusEvent<HTMLInputElement>) => void;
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

/** One override's enable switch with a visible state label, committed on change rather than on blur. */
function EnableSwitch({
  checked,
  data,
  disabled,
  onChange,
}: {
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
        data-override-enable-row=""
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
      </Stack>
      <Field.Description>{t("enabledHelp")}</Field.Description>
    </Field.Root>
  );
}

/** A read-only match preview for one existing override, using the current settled draft list. */
function OverrideMatchPreview({
  catalog,
  catalogEmpty,
  index,
  locked,
  matches,
  settling,
}: {
  readonly catalog: SessionModelsHold;
  readonly catalogEmpty: boolean;
  readonly index: number;
  readonly locked: boolean;
  readonly matches: OverrideMatches<OfferedModel>;
  readonly settling: boolean;
}) {
  const { t } = useMessages(messages);
  const [showAll, setShowAll] = useState(false);
  const listId = useId();
  let note: string | undefined;
  let state: string = matches.kind;
  if (settling) {
    note = t("matchLoading");
    state = "updating";
  } else if (matches.kind === "blank") {
    note = t("matchBlank");
  } else if (matches.kind === "invalid-pattern") {
    note = t("invalidPattern");
  } else if (catalog.kind === "loading") {
    note = t("matchLoading");
    state = catalog.kind;
  } else if (catalog.kind === "unavailable") {
    note = t("matchUnavailable", catalog.why);
    state = catalog.kind;
  } else if (catalog.kind === "failed") {
    note = t("matchUnavailable", catalog.error);
    state = catalog.kind;
  }
  if (note !== undefined) {
    return (
      <div
        aria-live="polite"
        data-match-state={state}
        data-override-match-preview={index}
        data-preview-control=""
        inert={locked}
      >
        <RowNote>{note}</RowNote>
      </div>
    );
  }

  const problem =
    matches.kind === "invalid-thresholds"
      ? t("matchInvalidThresholds")
      : undefined;
  const grouped = groupModelMatches(
    matches,
    showAll ? undefined : PREVIEW_LIST_LIMIT,
  );
  const counts =
    matches.kind === "disabled"
      ? t("matchDisabledCounts", matches.raw.length)
      : t("matchCounts", matches.raw.length, matches.applied.length);
  const stateLabels = {
    applied: t("matchApplied"),
    "not-applied": t("matchNotApplied"),
    shadowed: t("matchShadowed"),
  };
  return (
    <div
      data-match-state={matches.kind}
      data-override-match-preview={index}
      data-preview-control=""
      inert={locked}
    >
      {problem === undefined ? null : <RowNote>{problem}</RowNote>}
      <details data-match-details="">
        <summary
          aria-controls={matches.raw.length === 0 ? undefined : listId}
          aria-live="polite"
          data-match-summary=""
        >
          {counts}
        </summary>
        {matches.raw.length === 0 ? (
          <RowNote>
            {catalogEmpty ? t("matchEmptyCatalog") : t("matchNoMatches")}
          </RowNote>
        ) : (
          <>
            <div
              aria-label={t("matchListLabel")}
              data-match-list=""
              id={listId}
              role="group"
            >
              {grouped.providers.map((provider, providerIndex) => {
                const providerHeaderId = listId + "-provider-" + providerIndex;
                const providerLabel =
                  provider.providerName +
                  (provider.accountName === provider.providerName
                    ? ""
                    : " (" +
                      t("matchProviderAccount", provider.accountName) +
                      ")");
                return (
                  <section
                    aria-labelledby={providerHeaderId}
                    data-match-provider-account={provider.accountName}
                    data-match-provider-group={provider.provider}
                    data-match-provider-name={provider.providerName}
                    key={provider.provider}
                  >
                    <div data-match-provider-header="" id={providerHeaderId}>
                      {providerLabel}
                    </div>
                    {provider.states.map((stateGroup) => {
                      const stateHeaderId =
                        providerHeaderId + "-" + stateGroup.state;
                      const label = stateLabels[stateGroup.state];
                      return (
                        <section
                          aria-labelledby={stateHeaderId}
                          data-match-state-group={stateGroup.state}
                          key={stateGroup.state}
                        >
                          <div
                            data-match-state-count={stateGroup.total}
                            data-match-state-header={stateGroup.state}
                            id={stateHeaderId}
                            style={{
                              color: MATCH_STATE_COLORS[stateGroup.state],
                              fontWeight: 700,
                            }}
                          >
                            {t("matchStateCount", label, stateGroup.total)}
                          </div>
                          <ul>
                            {stateGroup.rows.map((row) => (
                              <li
                                data-match-model={row.model.id}
                                data-match-model-state={row.state}
                                data-match-model-status={row.state}
                                data-match-provider={provider.provider}
                                key={row.model.provider + "/" + row.model.id}
                              >
                                <span data-match-model-name>
                                  {row.model.name}
                                </span>
                                {" | "}
                                <code data-match-model-id>{row.model.id}</code>
                                {row.state === "shadowed" &&
                                  row.earlierOverride !== undefined ? (
                                    <div data-match-shadow-detail="">
                                      {t(
                                        "matchShadowedBy",
                                        row.earlierOverride + 1,
                                      )}
                                    </div>
                                  ) : null}
                              </li>
                            ))}
                          </ul>
                        </section>
                      );
                    })}
                  </section>
                );
              })}
            </div>
            {matches.raw.length > PREVIEW_LIST_LIMIT ? (
              <Button
                type="button"
                aria-controls={listId}
                aria-expanded={showAll}
                data-show-all-matches={index}
                disabled={locked}
                hierarchy="tertiary"
                onClick={() => setShowAll((current) => !current)}
              >
                {showAll
                  ? t("matchShowFewer")
                  : t("matchShowAll", matches.raw.length)}
              </Button>
            ) : null}
          </>
        )}
      </details>
    </div>
  );
}

/** One complete override field set, with its Remove control below the fields. */
function OverrideFieldset({
  catalog,
  catalogEmpty,
  entry,
  index,
  locked,
  matches,
  onBackground,
  onBlocking,
  onBlur,
  onEnabled,
  onPattern,
  onPreviewRefresh,
  onRemove,
  previewSettling,
}: {
  readonly catalog: SessionModelsHold;
  readonly catalogEmpty: boolean;
  readonly entry: DraftOverride;
  readonly index: number;
  readonly locked: boolean;
  readonly matches: OverrideMatches<OfferedModel>;
  readonly onBackground: (value: string) => void;
  readonly onBlocking: (value: string) => void;
  readonly onBlur: (event: FocusEvent<HTMLInputElement>) => void;
  readonly onEnabled: (checked: boolean) => void;
  readonly onPattern: (value: string) => void;
  readonly onPreviewRefresh: () => void;
  readonly onRemove: () => void;
  readonly previewSettling: boolean;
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
          onBlur={(event) => {
            onPreviewRefresh();
            onBlur(event);
          }}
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
        <OverrideMatchPreview
          catalog={catalog}
          catalogEmpty={catalogEmpty}
          index={index}
          locked={locked}
          matches={matches}
          settling={previewSettling}
        />
        <EnableSwitch
          checked={entry.enabled}
          data={{ "data-override-enabled": String(index) }}
          disabled={locked}
          onChange={onEnabled}
        />
        <div data-override-remove="">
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
      </Stack>
    </Fieldset.Root>
  );
}

/** The Pi's default thresholds and ordered model overrides, edited as one atomic draft. */
export function CompactionSettingsForm({
  held,
  kept,
  readOnly,
  workspace,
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
  const catalog = useSessionModels(workspace, "new");
  const draft = editedDraft ?? draftOf(stored);
  const {
    overrides: previewOverrides,
    refresh: refreshPreview,
    settling: previewSettling,
  } = usePreviewOverrides(draft.overrides);
  const rows = keyedOverrides(draft.overrides);
  const models = useMemo<readonly OfferedModel[]>(
    () =>
      catalog.kind === "ready"
        ? catalog.rows.flatMap((row) =>
            row.models.map((model) => ({
              accountName: row.name,
              contextWindow: model.contextWindow,
              id: model.model,
              name: model.name,
              provider: row.provider,
              providerName: row.providerName,
            })),
          )
        : [],
    [catalog],
  );
  const matchOverrides = useMemo(
    () => catalogOverrides(previewOverrides),
    [previewOverrides],
  );
  const matchResults = useMemo(
    () => previewModelMatches(models, matchOverrides),
    [models, matchOverrides],
  );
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
      {rows.length === 0 ? null : <RowNote>{t("matchCatalogScope")}</RowNote>}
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
                catalog={catalog}
                catalogEmpty={models.length === 0}
                entry={entry}
                index={index}
                locked={locked}
                matches={matchResults[index]!}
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
                onPreviewRefresh={refreshPreview}
                onRemove={() => removeAt(index)}
                previewSettling={previewSettling}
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
