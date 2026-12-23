// The central Preferences section: the same install-wide threshold form as the thing's Settings face, with the seeded
// thing found by kind at Pi root rather than by a hardcoded runtime id.
import { idOf, PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import {
  ErrorLine,
  NotAvailable,
  useThing,
  useThings,
  type ViewRoute,
} from "@earendil-works/pi-roam/v1/web";

import {
  CompactionSettingsForm,
  SETTINGS_READ,
} from "./compaction-settings.tsx";
import { CompactionSettingsKind } from "./contract.ts";

/** Settings parts have no route segments of their own. */
const NO_ROUTE: ViewRoute<undefined> = {
  value: undefined,
  inner: [],
  go: () => {},
  replace: () => {},
};

/** The central Preferences section, holding Pi's one compaction Settings thing and reusing its form. */
export function ContextAutocompactPreferences() {
  const listed = useThings(PI_WORKSPACE, {
    kind: CompactionSettingsKind,
    from: "here",
  });
  const row = listed.kind === "ready" ? listed.rows[0] : undefined;
  const thing =
    row === undefined ? undefined : idOf(CompactionSettingsKind, row);
  const hold = useThing(
    CompactionSettingsKind,
    PI_WORKSPACE,
    thing,
    SETTINGS_READ,
  );
  if (listed.kind === "failed") {
    return <ErrorLine text={listed.error} />;
  }
  if (hold.kind === "failed") {
    return <ErrorLine text={hold.error} />;
  }
  if (listed.kind === "unavailable" || hold.kind === "unavailable") {
    return <NotAvailable />;
  }
  if (listed.kind === "ready" && thing === undefined) {
    return <NotAvailable />;
  }
  if (
    listed.kind === "loading" ||
    hold.kind === "loading" ||
    thing === undefined
  ) {
    return null;
  }
  if (hold.kind !== "ready") {
    return null;
  }
  return (
    <CompactionSettingsForm
      held={hold.held}
      readOnly={false}
      kept={row?.kept ?? null}
      route={NO_ROUTE}
      thing={thing}
      workspace={PI_WORKSPACE}
    />
  );
}
